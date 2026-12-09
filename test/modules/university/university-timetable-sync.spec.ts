import { describe, expect, it, vi } from 'vitest';
import { UniversityService } from '../../../src/modules/university/services/university.service.js';

describe('UniversityService timetable & SubjectCatalog sync', () => {
  it('upserts timetable and synchronizes SubjectCatalog rows in PostgreSQL', async () => {
    const upsertTimetable = vi.fn().mockResolvedValue({
      id: 'tt-1',
      universityId: 'uni-1',
      branch: 'AIML',
      semester: 1,
      roomNo: 'Room 204',
      effectiveDate: '24/08/2026',
      schedule: [
        {
          day: 'Monday',
          slots: [
            {
              subjectName: 'Linear Algebra & Matrix Analysis',
              code: 'MA102',
              startTime: '09:00',
              endTime: '09:55',
              faculty: 'Dr. Mithilesh',
            },
          ],
        },
      ],
    });
    const deleteManyCatalog = vi.fn().mockResolvedValue({ count: 0 });
    const upsertCatalog = vi.fn().mockResolvedValue({});

    const fakePrisma = {
      timetable: { upsert: upsertTimetable },
      subjectCatalog: {
        count: vi.fn().mockResolvedValue(0),
        deleteMany: deleteManyCatalog,
        upsert: upsertCatalog,
      },
    } as any;

    const service = new UniversityService(
      fakePrisma,
      {} as any,
      {} as any,
      {} as any,
    );

    const saved = await service.saveTimetable({
      universityId: 'uni-1',
      branch: 'AIML',
      semester: 1,
      batch: 'All',
      roomNo: 'Room 204',
      effectiveDate: '24/08/2026',
      schedule: [
        {
          day: 'Monday',
          slots: [
            {
              subjectName: 'Linear Algebra & Matrix Analysis',
              code: 'MA102',
              startTime: '09:00',
              endTime: '09:55',
              faculty: 'Dr. Mithilesh',
            },
          ],
        },
      ],
    });

    expect(upsertTimetable).toHaveBeenCalledTimes(1);
    expect(deleteManyCatalog).toHaveBeenCalledTimes(1);
    expect(upsertCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          branch: 'AIML',
          code: 'MA102',
          credits: 4,
          source: 'timetable',
        }),
      }),
    );
    expect(saved.branch).toBe('AIML');
  });
});
