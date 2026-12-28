'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useStudentIdentity } from '@/hooks/useStudentIdentity';

interface BestLocationResult {
  latitude: number;
  longitude: number;
  accuracy: number;
}

function getBestLocation(options?: {
  desiredAccuracyMeters?: number;
  maxAccuracyMeters?: number;
  durationMs?: number;
  timeoutMs?: number;
}): Promise<BestLocationResult> {
  const {
    desiredAccuracyMeters = 30,
    maxAccuracyMeters = 500,
    durationMs = 9000,
    timeoutMs = 15000,
  } = options ?? {};

  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      reject(new Error('Geolocation is not supported by your browser.'));
      return;
    }

    let bestPosition: GeolocationPosition | null = null;
    let settled = false;
    let watchId: number | null = null;

    const cleanup = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      clearTimeout(timerId);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();

      if (!bestPosition) {
        reject(new Error('Unable to retrieve GPS coordinates.'));
        return;
      }

      const { latitude, longitude, accuracy } = bestPosition.coords;
      if (accuracy > maxAccuracyMeters) {
        reject(
          new Error(
            `GPS signal is too coarse (±${Math.round(accuracy)}m). Move near a window or enable Precise Location.`
          )
        );
        return;
      }

      resolve({ latitude, longitude, accuracy });
    };

    const timerId = setTimeout(finish, durationMs);

    watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (!bestPosition || position.coords.accuracy < bestPosition.coords.accuracy) {
          bestPosition = position;
        }
        if (position.coords.accuracy <= desiredAccuracyMeters) {
          finish();
        }
      },
      (error) => {
        if (bestPosition) {
          finish();
          return;
        }
        if (settled) return;
        settled = true;
        cleanup();

        switch (error.code) {
          case error.PERMISSION_DENIED:
            reject(new Error('Location permission denied! Enable GPS services to mark attendance.'));
            break;
          case error.POSITION_UNAVAILABLE:
            reject(new Error('Location information is unavailable. Turn on your device GPS.'));
            break;
          case error.TIMEOUT:
            reject(new Error('GPS request timed out. Move closer to an open window and retry.'));
            break;
          default:
            reject(new Error('An unknown geolocation error occurred.'));
            break;
        }
      },
      {
        enableHighAccuracy: true,
        timeout: timeoutMs,
        maximumAge: 0,
      }
    );
  });
}

export default function StudentCoursesPage() {
  const router = useRouter();
  const { studentName, matricNumber } = useStudentIdentity();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSemester, setSelectedSemester] = useState('Second Semester');
  const [activeTab, setActiveTab] = useState<'enrolled' | 'catalog'>('catalog');
  const [coursesList, setCoursesList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedCourseDetail, setSelectedCourseDetail] = useState<any | null>(null);

  // Hybrid Check-In Modal State
  const [checkInCourse, setCheckInCourse] = useState<{ id: string | number; code: string; title: string } | null>(null);
  const [sessionCodeInput, setSessionCodeInput] = useState('');
  const [checkingIn, setCheckingIn] = useState(false);

  useEffect(() => {
    let active = true;

    async function fetchCourses() {
      try {
        setErrorMsg(null);
        const res = await fetch('/api/student/courses', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));

        if (!active) return;

        if (!res.ok) {
          setErrorMsg(data.error || `Failed to load courses (${res.status})`);
          setCoursesList([]);
          return;
        }

        setCoursesList(Array.isArray(data.courses) ? data.courses : []);
      } catch (err) {
        console.error('Failed to load courses', err);
        if (active) {
          setErrorMsg('Network error while loading courses.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    fetchCourses();
    return () => {
      active = false;
    };
  }, []);

  const openCheckInModal = (course: any) => {
    setCheckInCourse({ id: course.id, code: course.code, title: course.title });
    setSessionCodeInput('');
  };

  const handleSubmitCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkInCourse) return;

    const cleanCode = sessionCodeInput.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      alert('Enter the 6-digit rotating session code displayed by your lecturer.');
      return;
    }

    setCheckingIn(true);
    try {
      const loc = await getBestLocation({
        desiredAccuracyMeters: 30,
        maxAccuracyMeters: 500,
        durationMs: 9000,
        timeoutMs: 15000,
      });

      const res = await fetch('/api/student/attendance/check-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courseId: checkInCourse.id,
          sessionCode: cleanCode,
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracyMeters: loc.accuracy,
        }),
      });

      const data = await res.json();
      if (res.ok) {
        alert(data.message);
        setCheckInCourse(null);
        window.location.reload();
      } else {
        alert(data.error || 'Check-in failed.');
      }
    } catch (err: any) {
      console.error('Check-in error', err);
      alert(err?.message || 'Failed to connect to attendance server.');
    } finally {
      setCheckingIn(false);
    }
  };

  const handleToggleEnrollment = async (courseId: string | number, currentStatus: string) => {
    const newStatus = currentStatus === 'Enrolled' ? 'Available' : 'Enrolled';
    const action = currentStatus === 'Enrolled' ? 'DROP' : 'ENROLL';

    try {
      const res = await fetch('/api/student/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId, action }),
      });

      if (res.ok) {
        setCoursesList((prev) =>
          prev.map((c) => (c.id === courseId ? { ...c, status: newStatus } : c))
        );
        alert(
          newStatus === 'Enrolled'
            ? 'Successfully registered for course!'
            : 'Course dropped from your schedule.'
        );
      } else {
        alert('Failed to update course registration. Please try again.');
      }
    } catch (err) {
      console.error('Network error updating enrollment', err);
    }
  };

  const filteredCourses = coursesList.filter((course) => {
    const matchesTab = activeTab === 'enrolled' ? course.status === 'Enrolled' : true;
    const matchesSemester = !selectedSemester || course.semester === selectedSemester;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      String(course.code || '').toLowerCase().includes(q) ||
      String(course.title || '').toLowerCase().includes(q);
    return matchesTab && matchesSemester && matchesSearch;
  });

  return (
    <main className="text-[#171717]">
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-[205px] flex-col bg-[#570015] px-5 py-7 text-white lg:flex shadow-xl">
        <div className="mb-12 border-b border-white/15 pb-6">
          <p className="text-lg font-bold tracking-wide">ABUAD</p>
          <p className="mt-1 text-xs text-white/65">Student Portal</p>
        </div>
        <nav className="space-y-2 text-sm">
          <Link href="/student/dashboard" className="block rounded-md px-3 py-3 text-white/75 hover:bg-white/10 transition">
            Dashboard
          </Link>
          <Link href="/student/courses" className="block rounded-md bg-white/12 px-3 py-3 font-semibold">
            My Courses
          </Link>
          <Link href="/student/attendance" className="block rounded-md px-3 py-3 text-white/75 hover:bg-white/10 transition">
            Attendance History
          </Link>
          <Link href="/student/complaints" className="block rounded-md px-3 py-3 text-white/75 hover:bg-white/10 transition">
            Complaints &amp; Disputes
          </Link>
          <Link href="/student/settings" className="block rounded-md px-3 py-3 text-white/75 hover:bg-white/10 transition">
            Settings
          </Link>
        </nav>
        <button
          onClick={() => router.push('/login')}
          className="mt-auto rounded-md border border-white/25 px-3 py-2.5 text-left text-sm text-white/85 transition hover:bg-white/10 cursor-pointer"
        >
          Sign out
        </button>
      </aside>

      <div className="min-h-screen lg:ml-[205px]">
        <header className="hidden lg:flex min-h-[76px] items-center justify-between border-b border-[#e9e3d8] bg-white/90 backdrop-blur-md px-5 sm:px-8 lg:px-10 sticky top-0 z-10">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8a6b67]">
              Course Registration &amp; Selection
            </p>
            <h1 className="mt-1 text-lg font-semibold">Manage Enrolled &amp; Catalog Courses</h1>
          </div>
          <div className="hidden text-right sm:block">
            <p className="text-sm font-semibold">{studentName}</p>
            <p className="mt-0.5 text-xs text-[#746d68]">{matricNumber}</p>
          </div>
        </header>

        <div className="mx-auto max-w-[1440px] px-5 py-7 sm:px-8 lg:px-10 space-y-8">
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 bg-white/95 backdrop-blur-sm p-5 rounded-lg border border-[#ead9d5] shadow-sm">
            <div className="flex rounded-md bg-[#eeece4] p-1 text-sm">
              <button
                onClick={() => setActiveTab('enrolled')}
                className={`rounded px-4 py-2 font-semibold transition cursor-pointer ${
                  activeTab === 'enrolled'
                    ? 'bg-[#590018] text-white shadow-sm'
                    : 'text-[#57494a] hover:bg-black/5'
                }`}
              >
                My Enrolled Courses ({coursesList.filter((c) => c.status === 'Enrolled').length})
              </button>
              <button
                onClick={() => setActiveTab('catalog')}
                className={`rounded px-4 py-2 font-semibold transition cursor-pointer ${
                  activeTab === 'catalog'
                    ? 'bg-[#590018] text-white shadow-sm'
                    : 'text-[#57494a] hover:bg-black/5'
                }`}
              >
                Browse Master Catalog ({coursesList.length})
              </button>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="text"
                placeholder="Search courses..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="px-4 py-2 rounded-md border border-[#ead9d5] bg-[#fbf9f0] text-sm text-[#171717] focus:outline-none focus:ring-2 focus:ring-[#590018]"
              />
              <div className="flex rounded-md bg-[#eeece4] p-1 text-sm">
                <button
                  onClick={() => setSelectedSemester('First Semester')}
                  className={`rounded px-3 py-2 font-semibold transition cursor-pointer ${
                    selectedSemester === 'First Semester'
                      ? 'bg-[#590018] text-white shadow-sm'
                      : 'text-[#57494a]'
                  }`}
                >
                  1st Sem
                </button>
                <button
                  onClick={() => setSelectedSemester('Second Semester')}
                  className={`rounded px-3 py-2 font-semibold transition cursor-pointer ${
                    selectedSemester === 'Second Semester'
                      ? 'bg-[#590018] text-white shadow-sm'
                      : 'text-[#57494a]'
                  }`}
                >
                  2nd Sem
                </button>
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {errorMsg}
            </div>
          )}

          {loading ? (
            <div className="text-center py-12 text-sm text-[#746d68]">Loading your course catalog...</div>
          ) : filteredCourses.length === 0 ? (
            <div className="rounded-lg border border-[#ead9d5] bg-white/95 p-10 text-center space-y-2">
              <p className="text-base font-semibold text-[#171717]">No courses match this view</p>
              <p className="text-xs text-[#746d68]">
                Loaded {coursesList.length} total course(s) from API for{' '}
                <span className="font-semibold">{selectedSemester}</span>. Try switching between 1st Sem
                and 2nd Sem, or confirm your student profile level/department matches the uploaded CSV.
              </p>
            </div>
          ) : (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {filteredCourses.map((course) => {
                const percentage =
                  course.total > 0 ? Math.round((course.present / course.total) * 100) : 0;
                return (
                  <article
                    key={course.id}
                    className="flex flex-col justify-between rounded-lg border border-[#ead9d5] bg-white/95 backdrop-blur-sm p-6 shadow-sm transition hover:shadow-md"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-4">
                        <span className="rounded-md bg-[#f7f2ec] px-3 py-1 text-xs font-bold text-[#650019]">
                          {course.code}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                            course.status === 'Enrolled'
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-stone-100 text-stone-700 border border-stone-200'
                          }`}
                        >
                          {course.status}
                        </span>
                      </div>
                      <h3 className="mt-4 text-lg font-semibold text-[#171717]">{course.title}</h3>
                      <p className="mt-1 text-xs text-[#746d68]">
                        Lecturer: <span className="font-medium text-[#514949]">{course.lecturer}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-[#746d68]">
                        Units: <span className="font-medium text-[#514949]">{course.units} Credit Units</span>
                      </p>
                    </div>

                    <div className="mt-6 border-t border-[#eee8df] pt-4 space-y-3">
                      {course.status === 'Enrolled' ? (
                        <>
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-[#746d68]">Attendance Standing</span>
                            <span className="font-bold text-cyan-800">{percentage}%</span>
                          </div>
                          <div className="h-[6px] overflow-hidden rounded-full bg-[#e9e7df]">
                            <div
                              className="h-full rounded-full bg-cyan-800"
                              style={{ width: `${percentage}%` }}
                            />
                          </div>
                          <button
                            onClick={() => openCheckInModal(course)}
                            className="w-full rounded-md bg-emerald-700 hover:bg-emerald-800 py-2 text-xs font-bold uppercase tracking-wider text-white transition shadow-sm cursor-pointer animate-pulse"
                          >
                            🔴 Check In Live Session
                          </button>
                        </>
                      ) : (
                        <p className="text-xs text-[#817874] italic">Available from department catalog.</p>
                      )}

                      <div className="flex gap-2">
                        <button
                          onClick={() => handleToggleEnrollment(course.id, course.status)}
                          className={`flex-1 rounded-md py-2 text-xs font-bold uppercase tracking-wider text-white transition cursor-pointer ${
                            course.status === 'Enrolled'
                              ? 'bg-rose-800 hover:bg-rose-900'
                              : 'bg-[#650019] hover:bg-[#7b1730]'
                          }`}
                        >
                          {course.status === 'Enrolled' ? 'Drop Course' : 'Register Course'}
                        </button>
                        <button
                          onClick={() => setSelectedCourseDetail(course)}
                          className="rounded-md border border-[#ead9d5] px-3 py-2 text-xs font-semibold text-[#650019] hover:bg-[#fbf4f2] transition cursor-pointer"
                        >
                          Details
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {checkInCourse && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
              <form
                onSubmit={handleSubmitCheckIn}
                className="bg-white rounded-lg max-w-md w-full p-6 shadow-xl border border-[#ead9d5] space-y-4"
              >
                <div className="flex items-start justify-between border-b border-[#ece6dd] pb-3">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wide text-emerald-700">
                      {checkInCourse.code}
                    </span>
                    <h3 className="text-lg font-semibold text-[#171717]">Hybrid Session Check-In</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => !checkingIn && setCheckInCourse(null)}
                    className="text-stone-400 hover:text-stone-700 font-bold text-lg cursor-pointer"
                  >
                    &times;
                  </button>
                </div>

                <p className="text-xs text-[#655d5d]">
                  Enter the rotating 6-digit code from your lecturer. Your device will sample GPS for up to 9 seconds and verify you are within the geofence cap.
                </p>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-[#57494a] mb-1.5">
                    6-Digit Session Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={sessionCodeInput}
                    onChange={(e) => setSessionCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="e.g. 482910"
                    disabled={checkingIn}
                    className="w-full rounded-md border border-[#ddd4ca] px-3.5 py-2.5 text-center text-xl font-mono font-bold tracking-[0.35em] focus:outline-none focus:ring-2 focus:ring-[#590018]"
                    required
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCheckInCourse(null)}
                    disabled={checkingIn}
                    className="rounded-md border border-[#ead9d5] px-4 py-2 text-xs font-bold uppercase tracking-wider text-[#650019] hover:bg-[#fbf4f2] cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={checkingIn}
                    className="rounded-md bg-emerald-700 hover:bg-emerald-800 px-4 py-2 text-xs font-bold uppercase tracking-wider text-white cursor-pointer disabled:opacity-50"
                  >
                    {checkingIn ? 'Verifying GPS...' : 'Verify & Check In'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {selectedCourseDetail && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
              <div className="bg-white rounded-lg max-w-lg w-full p-6 shadow-xl border border-[#ead9d5] space-y-4">
                <div className="flex items-start justify-between border-b border-[#ece6dd] pb-3">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wide text-[#650019]">
                      {selectedCourseDetail.code}
                    </span>
                    <h3 className="text-xl font-semibold text-[#171717]">{selectedCourseDetail.title}</h3>
                  </div>
                  <button
                    onClick={() => setSelectedCourseDetail(null)}
                    className="text-stone-400 hover:text-stone-700 font-bold text-lg cursor-pointer"
                  >
                    &times;
                  </button>
                </div>
                <div className="space-y-2 text-sm text-[#514949]">
                  <p>
                    <strong>Assigned Lecturer:</strong> {selectedCourseDetail.lecturer}
                  </p>
                  <p>
                    <strong>Semester:</strong> {selectedCourseDetail.semester}
                  </p>
                  <p>
                    <strong>Credit Units:</strong> {selectedCourseDetail.units}
                  </p>
                  <p>
                    <strong>Registration Status:</strong> {selectedCourseDetail.status}
                  </p>
                  {selectedCourseDetail.status === 'Enrolled' && (
                    <p>
                      <strong>Classes Attended:</strong> {selectedCourseDetail.present} out of{' '}
                      {selectedCourseDetail.total} sessions recorded.
                    </p>
                  )}
                </div>
                <div className="pt-4 border-t border-[#ece6dd] flex items-center justify-between">
                  <button
                    onClick={() => {
                      handleToggleEnrollment(selectedCourseDetail.id, selectedCourseDetail.status);
                      setSelectedCourseDetail(null);
                    }}
                    className={`px-4 py-2 rounded-md text-xs font-bold uppercase tracking-wider text-white transition cursor-pointer ${
                      selectedCourseDetail.status === 'Enrolled'
                        ? 'bg-rose-800 hover:bg-rose-900'
                        : 'bg-[#650019] hover:bg-[#7b1730]'
                    }`}
                  >
                    {selectedCourseDetail.status === 'Enrolled' ? 'Drop Course' : 'Register Course'}
                  </button>
                  <button
                    onClick={() => setSelectedCourseDetail(null)}
                    className="px-4 py-2 border border-[#ead9d5] text-[#650019] rounded-md text-xs font-bold uppercase tracking-wider hover:bg-[#fbf4f2] cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
