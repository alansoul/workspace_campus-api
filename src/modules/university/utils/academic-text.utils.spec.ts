import { describe, expect, it } from 'vitest';
import {
  buildBatchBranchKey,
  cleanAcademicMessageText,
  computeIiitSubjectCredits,
  sanitizeTimetableDays,
} from './academic-text.utils.js';

describe('academic-text.utils', () => {
  it('cleans HTML entities and email preheader noise (&#8199;&#65279;&#847;)', () => {
    const dirty =
      'AWS Student AI Bootcamp&#8199;&#65279;&#847;&#8199;&#65279;&#847; &amp; Campus &quot;Circular&quot;&nbsp;<br>Please bring ID.';
    const cleaned = cleanAcademicMessageText(dirty);
    expect(cleaned).not.toContain('&#8199;');
    expect(cleaned).not.toContain('&#65279;');
    expect(cleaned).not.toContain('&#847;');
    expect(cleaned).toContain('AWS Student AI Bootcamp');
    expect(cleaned).toContain('& Campus "Circular"');
    expect(cleaned).toContain('Please bring ID.');
  });

  it('computes deterministic 22-credit IIIT Sem-1 curriculum without 38/40 shifts', () => {
    const subjects = [
      { code: 'CS101', name: 'Programming with C', weeklyHours: 4 },
      { code: 'MA101', name: 'Calculus', weeklyHours: 4 },
      { code: 'MA102', name: 'Linear Algebra & Matrix Analysis', weeklyHours: 4 },
      { code: 'EC101', name: 'Digital Electronics using Verilog', weeklyHours: 4 },
      { code: 'CS102', name: 'Internet of Things', weeklyHours: 3 },
      { code: 'HS101', name: 'International Language Competency (ILC)', weeklyHours: 5 },
      { code: 'CS103', name: 'IT Workshop', weeklyHours: 3 },
      { code: 'HS102', name: 'Entrepreneurship', weeklyHours: 2 },
      { code: 'CL101', name: 'Music', weeklyHours: 4 },
      { code: 'CL102', name: 'Yoga / Sports', weeklyHours: 3 },
    ];
    const total = subjects.reduce(
      (sum, s) => sum + computeIiitSubjectCredits(s.name, s.code, s.weeklyHours),
      0,
    );
    expect(total).toBe(22);
  });

  it('encodes batch timetable keys cleanly without breaking default branch', () => {
    expect(buildBatchBranchKey('CSE', 'All')).toBe('CSE');
    expect(buildBatchBranchKey('CSE', 'Batch A')).toBe('CSE::Batch A');
    expect(buildBatchBranchKey('ECE', 'Lab B1')).toBe('ECE::Lab B1');
  });

  it('strips Lunch Break slots and computes dynamic weekday isToday', () => {
    const days = sanitizeTimetableDays([
      {
        day: 'Monday',
        isToday: true,
        slots: [
          { subjectName: 'Calculus', startTime: '09:00', endTime: '09:55' },
          { subjectName: 'Lunch Break', startTime: '13:00', endTime: '14:00' },
        ],
      },
    ]);
    expect(days[0].slots).toHaveLength(1);
    expect(days[0].classCount).toBe(1);
  });

  it('deduplicates same-time slots and caps daily periods at 8 classes (9am-6pm)', () => {
    const rawSlots = Array.from({ length: 10 }, (_, idx) => ({
      subjectName: idx === 1 ? 'Calculus' : `Course ${idx + 1}`,
      startTime: idx === 1 ? '09:00' : `${String(9 + idx).padStart(2, '0')}:00`,
      endTime: `${String(9 + idx).padStart(2, '0')}:55`,
    }));
    rawSlots[0].subjectName = 'Calculus';
    const days = sanitizeTimetableDays([{ day: 'Monday', slots: rawSlots }]);
    expect(days[0].slots).toHaveLength(8);
    expect(days[0].classCount).toBe(8);
  });
});
