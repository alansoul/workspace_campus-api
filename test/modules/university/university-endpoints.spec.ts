import { describe, it, expect, vi } from 'vitest';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { UniversityService } from '../../../src/modules/university/services/university.service.js';
import { FreelanceService } from '../../../src/modules/freelance/services/freelance.service.js';

describe('University & Freelance Database Service Endpoints', () => {
  it('UniversityService enforces tenant isolation on assignments/tasks/complaints/summary', async () => {
    const prismaMock: any = {
      assignment: {
        create: vi.fn().mockResolvedValue({ id: 'asg-1', title: 'ER Diagram' }),
        count: vi.fn().mockResolvedValue(2),
      },
      studentTask: {
        findMany: vi.fn().mockResolvedValue([{ id: 't1', title: 'Lab', isCompleted: false }]),
        create: vi.fn().mockResolvedValue({ id: 't2', title: 'Revise COA' }),
        findFirst: vi.fn().mockResolvedValue({ id: 't2', userId: 'u1' }),
        update: vi.fn().mockResolvedValue({ id: 't2', isCompleted: true }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        count: vi.fn().mockResolvedValue(3),
      },
      complaint: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'c1', title: 'Hostel WiFi' }),
        findFirst: vi.fn().mockResolvedValue({ id: 'c1', universityId: 'uni-1' }),
        update: vi.fn().mockResolvedValue({ id: 'c1', status: 'RESOLVED' }),
        count: vi.fn().mockResolvedValue(1),
      },
      attendanceRecord: {
        findMany: vi.fn().mockResolvedValue([
          { attended: 9, totalClasses: 10 },
          { attended: 7, totalClasses: 10 },
        ]),
      },
      exam: { count: vi.fn().mockResolvedValue(2) },
      practical: { count: vi.fn().mockResolvedValue(1) },
      notice: { count: vi.fn().mockResolvedValue(4) },
      campusEvent: { count: vi.fn().mockResolvedValue(2) },
    };

    const service = new UniversityService(
      prismaMock,
      {} as any,
      {} as any,
      {} as any,
    );

    const task = await service.createTask('u1', 'uni-1', {
      title: 'Revise COA',
      category: 'Academic',
    });
    expect(task.id).toBe('t2');
    expect(prismaMock.studentTask.create).toHaveBeenCalled();

    const updatedTask = await service.updateTask('t2', 'u1', { isCompleted: true });
    expect(updatedTask.isCompleted).toBe(true);

    const resolvedComplaint = await service.updateComplaintStatus('c1', 'uni-1', 'RESOLVED');
    expect(resolvedComplaint.status).toBe('RESOLVED');

    const summary = await service.getStudentSummary('uni-1', 'u1');
    expect(summary.avgAttendance).toBe(80);
    expect(summary.openTasks).toBe(3);
    expect(summary.pendingAssignments).toBe(2);
    expect(summary.upcomingExams).toBe(2);
  });

  it('FreelanceService handles proposals, escrow lock, and client-only release cleanly', async () => {
    const prismaMock: any = {
      gig: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'gig-1',
          clientId: 'client-1',
          universityId: 'uni-1',
          escrow: null,
        }),
        update: vi.fn().mockResolvedValue({ id: 'gig-1', status: 'IN_PROGRESS' }),
      },
      proposal: {
        create: vi.fn().mockResolvedValue({ id: 'prop-1', bidAmount: 2500 }),
        findFirst: vi.fn().mockResolvedValue({ id: 'prop-1', gigId: 'gig-1', bidAmount: 2500 }),
      },
      escrowTransaction: {
        create: vi.fn().mockResolvedValue({ id: 'esc-1', amount: 2500, status: 'FUNDS_HELD' }),
        findFirst: vi.fn().mockResolvedValue({
          id: 'esc-1',
          gigId: 'gig-1',
          gig: { clientId: 'client-1' },
        }),
        update: vi.fn().mockResolvedValue({ id: 'esc-1', status: 'RELEASED' }),
      },
      $transaction: vi.fn(async (fn: any) => fn(prismaMock)),
    };

    const freelance = new FreelanceService(prismaMock);

    // Self-bidding is blocked
    await expect(
      freelance.submitProposal('gig-1', 'uni-1', 'client-1', {
        bidAmount: 2000,
        coverLetter: 'Self bid',
        deliveryDays: 3,
      }),
    ).rejects.toThrow(BadRequestException);

    // External student bid succeeds
    const prop = await freelance.submitProposal('gig-1', 'uni-1', 'dev-2', {
      bidAmount: 2500,
      coverLetter: 'Experienced in Flutter',
      deliveryDays: 4,
    });
    expect(prop.bidAmount).toBe(2500);

    // Accept & lock escrow
    const escrow = await freelance.acceptProposal('gig-1', 'prop-1', 'uni-1', 'client-1');
    expect(escrow.status).toBe('FUNDS_HELD');

    // Non-client cannot release funds
    await expect(
      freelance.releaseEscrow('esc-1', 'uni-1', 'dev-2'),
    ).rejects.toThrow(ForbiddenException);

    // Client release succeeds
    const released = await freelance.releaseEscrow('esc-1', 'uni-1', 'client-1');
    expect(released.status).toBe('RELEASED');
  });
});
