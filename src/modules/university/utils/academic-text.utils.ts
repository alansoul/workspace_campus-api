/**
 * @file academic-text.utils.ts
 * @description Pure text-cleaning, subject credit calculation, batch-key building, and timetable sanitization helpers for Northstar Campus university modules.
 * @architecture Stateless utility module used by `UniversityService` and academic sync services to normalize scraped/synced email text, compute consistent course credits, and clean weekly timetable JSON before saving or returning it.
 */

/** Lookup table of common HTML named entities converted back into plain characters during text cleanup. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  hellip: '...',
  copy: '©',
  reg: '®',
  trade: '™',
  rupee: '₹',
};

/** Matches zero-width, directional, and non-printing Unicode characters often injected by email clients as preheader padding. */
const INVISIBLE_UNICODE_RE =
  /[\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u2000-\u200F\u202A-\u202F\u205F-\u206F\u2800\u3164\uFEFF]/g;

/**
 * Decodes HTML entities (named & numeric), strips email preheader padding fillers
 * (e.g. &#8199;&#65279;&#847;), normalizes quoted lines, and formats clean readable text.
 */
export function cleanAcademicMessageText(raw?: string | null): string {
  if (!raw) return '';
  let text = String(raw);

  // Decode double-encoded entities up to 2 passes (e.g. "&amp;nbsp;" -> "&nbsp;" -> " ")
  for (let pass = 0; pass < 2; pass += 1) {
    const prev = text;
    text = text
      .replace(/&#(\d+);/g, (_m, dec) => {
        const code = Number(dec);
        // Skip invalid or out-of-range Unicode code points
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
        // Filter common invisible email preheader spacers explicitly
        if (
          code === 160 ||
          (code >= 8192 && code <= 8207) ||
          code === 847 ||
          code === 65279 ||
          code === 173
        ) {
          return ' ';
        }
        return String.fromCodePoint(code);
      })
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
        const code = parseInt(hex, 16);
        // Skip invalid or out-of-range Unicode code points
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
        // Filter hex equivalents of non-breaking spaces and invisible formatting marks
        if (
          code === 0xa0 ||
          (code >= 0x2000 && code <= 0x200f) ||
          code === 0x034f ||
          code === 0xfeff
        ) {
          return ' ';
        }
        return String.fromCodePoint(code);
      })
      .replace(/&([a-zA-Z]+);/g, (full, name) => {
        return NAMED_ENTITIES[name.toLowerCase()] ?? full;
      });
    // Stop early when no entity replacements happened in this pass
    if (text === prev) break;
  }

  // Strip HTML tags gracefully if an HTML fragment slipped through
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ');

  // Normalize invisible chars & CRLF
  text = text
    .replace(INVISIBLE_UNICODE_RE, ' ')
    .replace(/\r\n?/g, '\n');

  // Clean lines, strip raw email quote markers & collapse noisy blank gaps
  const cleanedLines: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine
      .replace(/^>+\s?/, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();

    if (!line) {
      if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] !== '') {
        cleanedLines.push('');
      }
      continue;
    }

    // Stop before raw forwarded/reply header spam if already substantial content above
    if (
      cleanedLines.length >= 4 &&
      (/^-+\s*Original Message\s*-+$/i.test(line) ||
        /^On .+ wrote:$/i.test(line))
    ) {
      break;
    }

    cleanedLines.push(line);
  }

  return cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Deterministic IIIT-NR credit calculator (~22 credits/semester across 10 courses)
 * eliminating runtime credit shifts (e.g. 38 <-> 40) across Backend, Web, and Mobile.
 */
export function computeIiitSubjectCredits(
  subjectName: string,
  code = '',
  weeklyHours = 4,
): number {
  const n = `${subjectName} ${code}`.toLowerCase();

  // Audit / zero-credit life-skill & co-curricular courses
  if (/\b(music|yoga|sports|nss|ncc|audit|club|co-?curricular)\b|\b(ms101|yg101|cl101|cl102)\b/i.test(n)) {
    return 0;
  }

  // 1-credit orientation / seminar / entrepreneurship courses
  if (/\b(entrepreneurship|seminar|colloquium|ethics|environmental|en101|hs102)\b/i.test(n)) {
    return 1;
  }

  // 2-credit labs, workshops, IoT, and language competency courses
  if (
    /\b(workshop|internet of things|iot|international language|ilc|communication skill|cs102|cs103|it101|it102|il101|hs101)\b/i.test(
      n,
    )
  ) {
    return 2;
  }

  // 3-credit digital electronics / humanities / management theory
  if (
    /\b(digital electronics|verilog|de101|ec101|management|economics)\b/i.test(n)
  ) {
    return 3;
  }

  // 4-credit core mathematics & computer science courses
  if (
    /\b(linear algebra|calcul[au]s|programming with c|data structure|operating system|dbms|database|algorithm|computer network|discrete|probability|ma101|ma102|cs101|cs2\d\d|ds\d\d\d|ai\d\d\d)\b/i.test(
      n,
    )
  ) {
    return 4;
  }

  // Fallback: infer credits from weekly contact hours when the course title/code does not match a fixed rule
  if (weeklyHours <= 1) return 1;
  if (weeklyHours === 2) return 2;
  if (weeklyHours === 3) return 3;
  return 4;
}

/**
 * Builds the composite branch key used to store and query timetables in the database.
 *
 * When a specific lab/tutorial batch is supplied (e.g. `CSE` + `B1`), returns `CSE::B1`;
 * when batch is omitted or `'All'` / `'All Batches'`, returns only the uppercase branch code.
 */
export function buildBatchBranchKey(branch: string, batch?: string | null): string {
  const cleanBranch = (branch || 'CSE').trim().toUpperCase();
  const cleanBatch = (batch || '').trim();
  if (
    !cleanBatch ||
    cleanBatch.toUpperCase() === 'ALL' ||
    cleanBatch.toUpperCase() === 'ALL BATCHES'
  ) {
    return cleanBranch;
  }
  return `${cleanBranch}::${cleanBatch}`;
}

/**
 * Sanitizes a weekly timetable schedule array by dropping empty or break slots,
 * deduplicating repeated entries per day, sorting slots chronologically (capped at 8/day),
 * and marking which weekday matches today in the given time zone.
 */
export function sanitizeTimetableDays(schedule: unknown, timeZone = 'Asia/Kolkata'): any[] {
  if (!Array.isArray(schedule)) return [];
  // Step 1: Resolve today's weekday name in the requested time zone (defaults to Asia/Kolkata)
  const weekdayNames = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ];
  const todayLabel = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    timeZone,
  })
    .format(new Date())
    .toLowerCase();
  // Fall back to the local runtime weekday if Intl returned an unexpected string
  const normalizedToday = weekdayNames.some((w) => w.toLowerCase() === todayLabel)
    ? todayLabel
    : weekdayNames[new Date().getDay()].toLowerCase();

  // Step 2: Normalize each day's slots, sort chronologically, and tag today's schedule
  return schedule.map((dayObj: any) => {
    const rawSlots = Array.isArray(dayObj?.slots) ? dayObj.slots : [];
    const seenKeys = new Set<string>();
    const filteredSlots = rawSlots
      .filter((slot: any) => {
        const subj = String(slot?.subjectName || '').trim().toLowerCase();
        // Drop blank slots and non-instructional meal/recess breaks
        if (!subj) return false;
        if (/\b(lunch|recess|tea break|break)\b/i.test(subj)) return false;
        const startTime = String(slot?.startTime || '').trim().toLowerCase();
        // Deduplicate by startTime + subject so repeated parser rows don't double-book a period
        const dedupKey = `${startTime}::${subj}`;
        if (seenKeys.has(dedupKey)) return false;
        seenKeys.add(dedupKey);
        return true;
      })
      .sort((a: any, b: any) => {
        // Put entries without a startTime at the end ('99:99') when sorting
        const aTime = String(a?.startTime || '99:99');
        const bTime = String(b?.startTime || '99:99');
        return aTime.localeCompare(bTime);
      })
      .slice(0, 8);
    // Step 3: Flag whether this day (and every slot within it) is today
    const dayName = String(dayObj?.day || '');
    const isToday = dayName.trim().toLowerCase() === normalizedToday;
    return {
      ...dayObj,
      isToday,
      classCount: filteredSlots.length,
      slots: filteredSlots.map((slot: any) => ({
        ...slot,
        isToday,
      })),
    };
  });
}
