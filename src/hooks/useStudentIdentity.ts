'use client';

import { useEffect, useState } from 'react';

interface StudentIdentity {
  studentName: string;
  matricNumber: string;
}

const FALLBACK_IDENTITY: StudentIdentity = {
  studentName: 'Student',
  matricNumber: '',
};

export function useStudentIdentity(): StudentIdentity {
  const [identity, setIdentity] = useState<StudentIdentity>(FALLBACK_IDENTITY);

  useEffect(() => {
    let active = true;

    async function loadIdentity() {
      try {
        const res = await fetch('/api/student/dashboard', { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (!active) return;

        setIdentity({
          studentName: json.studentName || FALLBACK_IDENTITY.studentName,
          matricNumber: json.matricNumber || FALLBACK_IDENTITY.matricNumber,
        });
      } catch {
        // Keep fallback if network fails
      }
    }

    loadIdentity();
    return () => {
      active = false;
    };
  }, []);

  return identity;
}
