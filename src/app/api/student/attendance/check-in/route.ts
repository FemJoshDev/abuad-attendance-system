import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { db } from '@/lib/db';

const HARD_MAX_METERS = 250;
const ACCURACY_REVIEW_THRESHOLD_METERS = 250;
const CODE_GRACE_WINDOW_MS = 120_000; // 2 minutes max age for previous code grace check

// Helper: Haversine formula to calculate distance in meters between two GPS points
function calculateDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3;
  const toRad = (value: number) => (value * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function getClientIp(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0]?.trim() || null;
  }
  return req.headers.get('x-real-ip')?.trim() || null;
}

export async function POST(req: Request) {
  try {
    // 1. Account/session binding (never trust studentId from body)
    const session = await getServerSession(authOptions);
    if (!session || !session.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { courseId, latitude, longitude, accuracyMeters, sessionCode } = await req.json();

    if (!courseId || latitude === undefined || longitude === undefined) {
      return NextResponse.json(
        { error: 'Location services are required. Please enable GPS on your device.' },
        { status: 400 }
      );
    }

    const normalizedCode = String(sessionCode || '').trim();
    if (!/^\d{6}$/.test(normalizedCode)) {
      return NextResponse.json(
        { error: 'Please enter the current 6-digit session code from your lecturer.' },
        { status: 400 }
      );
    }

    const studentLat = Number(latitude);
    const studentLng = Number(longitude);

    if (
      !Number.isFinite(studentLat) ||
      !Number.isFinite(studentLng) ||
      Math.abs(studentLat) > 90 ||
      Math.abs(studentLng) > 180
    ) {
      return NextResponse.json(
        { error: 'Invalid GPS coordinates. Please refresh your location and try again.' },
        { status: 400 }
      );
    }

    const parsedAccuracy = Number(accuracyMeters);
    const safeAccuracy =
      Number.isFinite(parsedAccuracy) && parsedAccuracy >= 0 ? parsedAccuracy : null;

    const student = await db.user.findUnique({
      where: { email: session.user.email },
    });

    if (!student || student.role !== 'STUDENT') {
      return NextResponse.json({ error: 'Student record not found.' }, { status: 404 });
    }

    const activeSession: any = await (db.attendanceSession as any).findFirst({
      where: {
        courseId: String(courseId),
        isOpen: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (!activeSession) {
      return NextResponse.json(
        { error: 'Course attendance is not yet open by the lecturer.' },
        { status: 400 }
      );
    }

    if (activeSession.latitude === null || activeSession.longitude === null) {
      return NextResponse.json(
        { error: 'Lecturer location anchor is missing. Please ask your lecturer to restart the session with GPS enabled.' },
        { status: 400 }
      );
    }

    // 2. Enforce hard <= 250m geofence ceiling BEFORE accepting the code
    const distanceMeters = calculateDistanceMeters(
      studentLat,
      studentLng,
      activeSession.latitude,
      activeSession.longitude
    );

    const effectiveRadius = Math.min(activeSession.radiusMeters || 50, HARD_MAX_METERS);

    if (distanceMeters > effectiveRadius) {
      return NextResponse.json(
        {
          error: `Geofence Violation: You are approximately ${Math.round(distanceMeters)}m away (hard cap: ${effectiveRadius}m). You must be near the lecture hall to check in.`,
        },
        { status: 400 }
      );
    }

    // 3. Verify rotating session code with 1-step grace window
    const currentCode = String(activeSession.sessionCode || '').trim();
    const previousCode = String(activeSession.previousSessionCode || '').trim();
    const codeAgeMs = activeSession.codeUpdatedAt
      ? Date.now() - new Date(activeSession.codeUpdatedAt).getTime()
      : 0;

    const matchesCurrent = currentCode.length > 0 && normalizedCode === currentCode;
    const matchesPreviousGrace =
      previousCode.length > 0 &&
      normalizedCode === previousCode &&
      codeAgeMs <= CODE_GRACE_WINDOW_MS;

    if (!matchesCurrent && !matchesPreviousGrace) {
      return NextResponse.json(
        { error: 'Invalid or expired session code. Ask your lecturer for the current rotating code.' },
        { status: 400 }
      );
    }

    // 4. One check-in per account per session
    const existingLog = await db.attendanceLog.findFirst({
      where: {
        sessionId: activeSession.id,
        studentId: student.id,
      },
    });

    if (existingLog) {
      return NextResponse.json(
        { error: 'You have already checked in for this attendance session.' },
        { status: 400 }
      );
    }

    // 5. Accuracy-aware status: flag coarse/missing accuracy as PENDING_REVIEW
    const needsReview =
      safeAccuracy === null || safeAccuracy > ACCURACY_REVIEW_THRESHOLD_METERS;
    const status = needsReview ? 'PENDING_REVIEW' : 'PRESENT';

    const ipAddress = getClientIp(req);
    const userAgent = req.headers.get('user-agent')?.slice(0, 255) || null;

    await (db.attendanceLog as any).create({
      data: {
        sessionId: activeSession.id,
        studentId: student.id,
        status,
        latitude: studentLat,
        longitude: studentLng,
        accuracyMeters: safeAccuracy,
        distanceMeters: Math.round(distanceMeters),
        ipAddress,
        userAgent,
      },
    });

    return NextResponse.json({
      success: true,
      status,
      message: needsReview
        ? `Check-in submitted for lecturer review (${Math.round(distanceMeters)}m away, GPS accuracy ${safeAccuracy === null ? 'unavailable' : `±${Math.round(safeAccuracy)}m`}).`
        : `Successfully checked in! You are ${Math.round(distanceMeters)}m from the lecturer anchor.`,
    });
  } catch (error: any) {
    console.error('ERROR_STUDENT_CHECK_IN:', error);
    return NextResponse.json({ error: `Internal Server Error: ${error.message}` }, { status: 500 });
  }
}
