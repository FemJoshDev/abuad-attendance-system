// src/app/api/student/courses/route.ts
import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/app/api/auth/[...nextauth]/route';
import { db } from '@/lib/db';

// Helper to format Prisma Enum semesters into user-friendly display text
const formatSemester = (semester: string) => {
  return semester === 'SECOND' ? 'Second Semester' : 'First Semester';
};

// Normalize level helper in case student.level is "100" or "LEVEL_100"
const normalizeLevel = (lvl?: string | null) => {
  if (!lvl) return null;
  const trimmed = lvl.trim().toUpperCase();
  if (!trimmed) return null;
  return trimmed.startsWith('LEVEL_') ? trimmed : `LEVEL_${trimmed}`;
};

// Normalize department strings so "&", "and", punctuation, casing, and extra spaces match
const normalizeDepartment = (dept?: string | null) => {
  if (!dept) return null;
  return dept
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

// 1. GET: Fetch master course catalog, student's current enrollments, and admin-pushed carryovers
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Find the logged-in student (case-insensitive email fallback via findFirst if needed)
    const student: any = await db.user.findUnique({
      where: { email: session.user.email },
      include: {
        enrollments: {
          include: {
            course: {
              include: {
                attendanceSessions: true,
              },
            },
          },
        },
        attendanceLogs: true,
      },
    });

    if (!student) {
      return NextResponse.json({ error: 'Student profile not found' }, { status: 404 });
    }

    // Get all course IDs the student is explicitly enrolled in (includes admin-pushed carryovers)
    const studentEnrollments = await db.courseEnrollment.findMany({
      where: { studentId: student.id },
      select: { courseId: true },
    });
    const enrolledCourseIds = new Set(studentEnrollments.map((e: any) => e.courseId));
    const enrolledIds = Array.from(enrolledCourseIds) as string[];

    const normalizedStudentLevel = normalizeLevel(student.level);
    const normalizedStudentDept = normalizeDepartment(student.department);

    // Fetch active courses for the student's level (or any enrolled/carryover courses),
    // then apply punctuation-safe department matching in memory so "&" vs "and" never breaks.
    const whereClause: any = {
      isActive: true,
    };

    if (normalizedStudentLevel && enrolledIds.length > 0) {
      whereClause.OR = [
        { level: normalizedStudentLevel },
        { id: { in: enrolledIds } },
      ];
    } else if (normalizedStudentLevel) {
      whereClause.level = normalizedStudentLevel;
    } else if (enrolledIds.length > 0) {
      whereClause.id = { in: enrolledIds };
    }

    const candidateCourses: any[] = await (db.course as any).findMany({
      where: whereClause,
      include: {
        lecturers: true, // Multi-lecturer schema relation support
        attendanceSessions: {
          include: {
            logs: {
              where: { studentId: student.id },
            },
          },
        },
      },
    });

    const filteredCourses = candidateCourses.filter((course: any) => {
      // Always keep explicitly enrolled / carryover courses
      if (enrolledCourseIds.has(course.id)) {
        return true;
      }

      // If student has no department set, allow level-matched catalog courses
      if (!normalizedStudentDept) {
        return true;
      }

      const normalizedCourseDept = normalizeDepartment(course.department);
      return (
        normalizedCourseDept === null ||
        normalizedCourseDept === '' ||
        normalizedCourseDept === 'general' ||
        normalizedCourseDept === normalizedStudentDept
      );
    });

    const catalogWithStatus = filteredCourses.map((course: any) => {
      const isEnrolled = enrolledCourseIds.has(course.id);

      const totalSessions = course.attendanceSessions?.length || 0;
      // Count total sessions where student has an AttendanceLog marked PRESENT
      const presentCount = (course.attendanceSessions || []).reduce((acc: number, session: any) => {
        const studentLog = (session.logs || []).find((log: any) => log.status === 'PRESENT');
        return studentLog ? acc + 1 : acc;
      }, 0);

      // Join multiple lecturer names or fallback
      const lecturerName =
        (course.lecturers || []).map((l: any) => l.fullName).join(', ') || 'Department Faculty';

      return {
        id: course.id,
        code: course.code,
        title: course.title,
        semester: formatSemester(course.semester),
        lecturer: lecturerName,
        units: course.units,
        status: isEnrolled ? 'Enrolled' : 'Available',
        present: presentCount,
        total: totalSessions,
      };
    });

    return NextResponse.json({ courses: catalogWithStatus });
  } catch (error) {
    console.error('Error fetching student courses:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

// 2. POST: Register or Drop a Course
export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { courseId, action } = await req.json(); // action: 'ENROLL' or 'DROP'

    if (!courseId || !action) {
      return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
    }

    const student: any = await db.user.findUnique({
      where: { email: session.user.email },
    });

    if (!student) {
      return NextResponse.json({ error: 'Student not found' }, { status: 404 });
    }

    if (action === 'ENROLL') {
      // Create record in db.courseEnrollment using studentId
      await (db.courseEnrollment as any).upsert({
        where: {
          studentId_courseId: {
            studentId: student.id,
            courseId: courseId,
          },
        },
        create: {
          studentId: student.id,
          courseId: courseId,
        },
        update: {},
      });

      return NextResponse.json({ success: true, message: 'Successfully registered for course!' });
    } else if (action === 'DROP') {
      // Delete record from db.courseEnrollment using studentId
      await (db.courseEnrollment as any).deleteMany({
        where: {
          studentId: student.id,
          courseId: courseId,
        },
      });

      return NextResponse.json({ success: true, message: 'Course dropped from your schedule.' });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Error updating course enrollment:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
