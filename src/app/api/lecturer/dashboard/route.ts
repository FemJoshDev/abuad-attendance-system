import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { db } from '@/lib/db';

const CODE_ROTATION_MS = 45_000;

function generateSessionCode(): string {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

async function ensureRotatedSessionCode(activeSession: any) {
  if (!activeSession) return activeSession;

  const now = Date.now();
  const lastUpdated = activeSession.codeUpdatedAt
    ? new Date(activeSession.codeUpdatedAt).getTime()
    : new Date(activeSession.createdAt).getTime();

  const currentCode = activeSession.sessionCode || generateSessionCode();
  const needsInit = !activeSession.sessionCode;
  const needsRotation = now - lastUpdated >= CODE_ROTATION_MS;

  if (!needsInit && !needsRotation) {
    return activeSession;
  }

  const nextCode = generateSessionCode();
  const updatedAt = new Date();

  const updated = await (db.attendanceSession as any).update({
    where: { id: activeSession.id },
    data: {
      sessionCode: nextCode,
      previousSessionCode: currentCode,
      codeUpdatedAt: updatedAt,
    },
    include: {
      course: true,
      logs: true,
    },
  });

  return updated;
}

// 1. GET: Fetch assigned courses, active sessions, live attendance count, and CSV export
export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const lecturer: any = await db.user.findUnique({
      where: { email: session.user.email },
    });

    if (!lecturer) {
      return NextResponse.json({ error: 'Lecturer record not found' }, { status: 404 });
    }

    if (lecturer.role !== 'LECTURER' && lecturer.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden: Access restricted to faculty members.' }, { status: 403 });
    }

    const resolvedName =
      lecturer.fullName ||
      lecturer.name ||
      (lecturer.email ? lecturer.email.split('@')[0].replace('.', ' ') : 'Faculty Member');

    const courses = await db.course.findMany({
      where: {
        lecturers: {
          some: { id: lecturer.id },
        },
      },
      include: {
        enrollments: true,
      },
    });

    const assignedCourses = courses.map((c) => ({
      id: c.id,
      code: c.code,
      title: c.title,
      studentsEnrolled: c.enrollments.length,
    }));

    const courseIds = courses.map((c) => c.id);
    let activeSession: any = await (db.attendanceSession as any).findFirst({
      where: {
        courseId: { in: courseIds },
        isOpen: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
      include: {
        course: true,
        logs: true,
      },
    });

    if (activeSession) {
      activeSession = await ensureRotatedSessionCode(activeSession);
    }

    // Check if query params ask for CSV export for a specific session ID
    const url = new URL(req.url);
    const exportSessionId = url.searchParams.get('exportSessionId');
    if (exportSessionId) {
      const targetSession = await db.attendanceSession.findUnique({
        where: { id: exportSessionId },
        include: {
          course: true,
          logs: {
            include: { student: true },
          },
        },
      });

      if (targetSession) {
        let csvContent = "Student Name,Matric Number,Email,Status,Distance (m),Accuracy (m),Marked At\n";
        targetSession.logs.forEach((log: any) => {
          csvContent += `"${log.student.fullName}","${log.student.matricNumber || 'N/A'}","${log.student.email}","${log.status}",${log.distanceMeters || 0},${log.accuracyMeters ?? 'N/A'},"${log.markedAt.toISOString()}"\n`;
        });

        return new NextResponse(csvContent, {
          status: 200,
          headers: {
            'Content-Type': 'text/csv',
            'Content-Disposition': `attachment; filename="${targetSession.course.code}_attendance.csv"`,
          },
        });
      }
    }

    return NextResponse.json({
      lecturerName: resolvedName,
      lecturerEmail: lecturer.email,
      assignedCourses,
      activeSession: activeSession
        ? {
            id: activeSession.id,
            courseCode: activeSession.course.code,
            sessionCode: activeSession.sessionCode,
            codeUpdatedAt: activeSession.codeUpdatedAt,
            rotationSeconds: Math.round(CODE_ROTATION_MS / 1000),
            radiusMeters: Math.min(activeSession.radiusMeters || 50, 250),
            latitude: activeSession.latitude,
            longitude: activeSession.longitude,
            anchorAccuracyMeters: activeSession.anchorAccuracyMeters ?? null,
            checkedInCount: activeSession.logs ? activeSession.logs.length : 0,
          }
        : null,
    });
  } catch (error: any) {
    console.error('Error fetching lecturer dashboard:', error);
    return NextResponse.json({ error: `Internal Server Error: ${error.message}` }, { status: 500 });
  }
}

// 2. POST: Start, Rotate Code, or End an Attendance Session
export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { action, courseId, radiusMeters, latitude, longitude, accuracyMeters, sessionId } =
      await req.json();

    const lecturer = await db.user.findUnique({
      where: { email: session.user.email },
    });

    if (!lecturer) {
      return NextResponse.json({ error: 'Lecturer record not found' }, { status: 404 });
    }

    if (lecturer.role !== 'LECTURER' && lecturer.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden: Access restricted to faculty members.' }, { status: 403 });
    }

    if (action === 'START') {
      if (!courseId) {
        return NextResponse.json({ error: 'Course ID is required' }, { status: 400 });
      }

      if (latitude === undefined || longitude === undefined || latitude === null || longitude === null) {
        return NextResponse.json(
          { error: 'Live GPS location is required to anchor classroom geofence.' },
          { status: 400 }
        );
      }

      const lat = Number(latitude);
      const lng = Number(longitude);

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        Math.abs(lat) > 90 ||
        Math.abs(lng) > 180
      ) {
        return NextResponse.json(
          { error: 'Invalid GPS coordinates. Please refresh location and try again.' },
          { status: 400 }
        );
      }

      const parsedRadius = Number(radiusMeters);
      const safeRadius =
        Number.isFinite(parsedRadius) && parsedRadius > 0
          ? Math.min(parsedRadius, 250)
          : 50;

      const parsedAccuracy = Number(accuracyMeters);
      const safeAccuracy =
        Number.isFinite(parsedAccuracy) && parsedAccuracy >= 0 ? parsedAccuracy : null;

      await (db.attendanceSession as any).updateMany({
        where: {
          courseId,
          isOpen: true,
        },
        data: {
          isOpen: false,
          closedAt: new Date(),
        },
      });

      const generatedCode = generateSessionCode();
      const now = new Date();

      const newSession: any = await (db.attendanceSession as any).create({
        data: {
          courseId,
          isOpen: true,
          sessionCode: generatedCode,
          previousSessionCode: null,
          codeUpdatedAt: now,
          radiusMeters: safeRadius,
          latitude: lat,
          longitude: lng,
          anchorAccuracyMeters: safeAccuracy,
          anchorUpdatedAt: now,
        },
        include: { course: true },
      });

      return NextResponse.json({
        success: true,
        message: 'Attendance session started!',
        activeSession: {
          id: newSession.id,
          courseCode: newSession.course.code,
          sessionCode: newSession.sessionCode,
          codeUpdatedAt: newSession.codeUpdatedAt,
          rotationSeconds: Math.round(CODE_ROTATION_MS / 1000),
          radiusMeters: newSession.radiusMeters,
          latitude: newSession.latitude,
          longitude: newSession.longitude,
          anchorAccuracyMeters: newSession.anchorAccuracyMeters ?? safeAccuracy,
          checkedInCount: 0,
        },
      });
    } else if (action === 'ROTATE_CODE') {
      if (!sessionId) {
        return NextResponse.json({ error: 'Session ID is required' }, { status: 400 });
      }

      const existing: any = await (db.attendanceSession as any).findUnique({
        where: { id: sessionId },
        include: { course: true, logs: true },
      });

      if (!existing || !existing.isOpen) {
        return NextResponse.json({ error: 'Active session not found.' }, { status: 404 });
      }

      const nextCode = generateSessionCode();
      const now = new Date();

      const updated: any = await (db.attendanceSession as any).update({
        where: { id: sessionId },
        data: {
          sessionCode: nextCode,
          previousSessionCode: existing.sessionCode,
          codeUpdatedAt: now,
        },
        include: { course: true, logs: true },
      });

      return NextResponse.json({
        success: true,
        activeSession: {
          id: updated.id,
          courseCode: updated.course.code,
          sessionCode: updated.sessionCode,
          codeUpdatedAt: updated.codeUpdatedAt,
          rotationSeconds: Math.round(CODE_ROTATION_MS / 1000),
          radiusMeters: Math.min(updated.radiusMeters || 50, 250),
          latitude: updated.latitude,
          longitude: updated.longitude,
          anchorAccuracyMeters: updated.anchorAccuracyMeters ?? null,
          checkedInCount: updated.logs ? updated.logs.length : 0,
        },
      });
    } else if (action === 'END') {
      if (!sessionId) {
        return NextResponse.json({ error: 'Session ID is required' }, { status: 400 });
      }

      await (db.attendanceSession as any).update({
        where: { id: sessionId },
        data: {
          isOpen: false,
          closedAt: new Date(),
        },
      });

      return NextResponse.json({ success: true, message: 'Attendance session ended.' });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    console.error('Error managing attendance session:', error);
    return NextResponse.json({ error: `Internal Server Error: ${error.message}` }, { status: 500 });
  }
}
