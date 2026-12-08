import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  CreatePracticalDto,
  TogglePracticalCompleteDto,
  UpdateAssignmentStatusDto,
} from './university.dto.js';

describe('University DTOs under strict ValidationPipe', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  it('accepts UpdateAssignmentStatusDto status payload', async () => {
    const out = await pipe.transform(
      { status: 'Submitted' },
      { type: 'body', metatype: UpdateAssignmentStatusDto },
    );
    expect(out.status).toBe('Submitted');
  });

  it('accepts TogglePracticalCompleteDto completed boolean payload', async () => {
    const out = await pipe.transform(
      { completed: true },
      { type: 'body', metatype: TogglePracticalCompleteDto },
    );
    expect(out.completed).toBe(true);
  });

  it('accepts CreatePracticalDto with optional dueDateStr', async () => {
    const out = await pipe.transform(
      {
        title: 'Verilog ALU Design',
        subject: 'DE101',
        labName: 'VLSI Lab',
        dueDateStr: '2026-12-15',
      },
      { type: 'body', metatype: CreatePracticalDto },
    );
    expect(out.dueDateStr).toBe('2026-12-15');
  });
});
