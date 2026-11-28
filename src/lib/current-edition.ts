import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { addDaysIsoDate } from '@/lib/combi-cutoff';
import { sendFinalStandingsEmail } from '@/lib/tournament-report-email';

export type CurrentEditionRef = {
  id: string;
  title: string;
  number: number;
  slug: string;
  status: string;
  slot?: string | null;
};

const editionSelect = {
  id: true,
  title: true,
  number: true,
  slug: true,
  status: true,
  slot: true,
} as const;

/** Editions that are no longer the live cup. */
export const FINISHED_EDITION_STATUSES = ['COMPLETED', 'FINISHED', 'ARCHIVED', 'CANCELLED'] as const;

/** Next edition number when creating a new cup in the database. */
export async function getNextEditionNumber(): Promise<number> {
  const max = await prisma.edition.aggregate({ _max: { number: true } });
  return (max._max.number ?? 0) + 1;
}

/**
 * Live cup for scores, standings, website, and mobile — slot A when set, else highest active edition.
 */
export async function resolveCurrentEdition(): Promise<CurrentEditionRef | null> {
  let live = await prisma.edition.findFirst({
    where: { slot: 'A', status: { in: ['IN_PROGRESS', 'REGISTRATION_OPEN', 'UPCOMING'] } },
    select: editionSelect,
  });

  if (!live) {
    live = await prisma.edition.findFirst({
      where: {
        status: { notIn: [...FINISHED_EDITION_STATUSES, 'DRAFT'] },
      },
      orderBy: { number: 'desc' },
      select: editionSelect,
    });
  }

  if (live) {
    await archiveEditionsBefore(live.id, live.number);
  }

  return live;
}

/** Mark every older edition as completed so only the live cup stays active. */
export async function archiveEditionsBefore(liveEditionId: string, liveNumber: number) {
  const olderEditions = await prisma.edition.findMany({
    where: {
      id: { not: liveEditionId },
      number: { lt: liveNumber },
      status: { notIn: [...FINISHED_EDITION_STATUSES] },
    },
    select: { id: true, number: true },
  });

  for (const ed of olderEditions) {
    try {
      console.log(`[archiveEditionsBefore] Dispatching final standings email & Excel report for older edition ${ed.number}...`);
      await sendFinalStandingsEmail({
        editionId: ed.id,
        triggerReason: 'FINALS_END',
      });
    } catch (err) {
      console.error(`[archiveEditionsBefore] Failed to send report email for edition ${ed.number}:`, err);
    }
  }

  await prisma.edition.updateMany({
    where: {
      id: { not: liveEditionId },
      number: { lt: liveNumber },
      status: { notIn: [...FINISHED_EDITION_STATUSES] },
    },
    data: { status: 'COMPLETED', slot: null },
  });
}

const liveEditionPlayerInclude = {
  patterns: { orderBy: { sequence: 'asc' as const } },
} satisfies Prisma.EditionInclude;

export type LiveEditionForPlayers = Prisma.EditionGetPayload<{
  include: typeof liveEditionPlayerInclude;
}>;

/** Tournament A with patterns — used by mobile score/combi flows. */
export async function resolveLiveEditionForPlayers(): Promise<LiveEditionForPlayers | null> {
  const ref = await resolveCurrentEdition();
  if (!ref) return null;
  return prisma.edition.findUnique({
    where: { id: ref.id },
    include: liveEditionPlayerInclude,
  });
}

/** Full edition row for player/mobile dashboards (Tournament A). */
export async function resolveCurrentEditionRecord(include?: Prisma.EditionInclude) {
  const ref = await resolveCurrentEdition();
  if (!ref) return null;
  return prisma.edition.findUnique({
    where: { id: ref.id },
    include,
  });
}

const registrationEditionSelect = {
  id: true,
  title: true,
  number: true,
  theme: true,
  themeDescription: true,
  themeHint: true,
  rules: true,
  enrollmentFee: true,
  registrationEndDate: true,
  paymentQrUrl: true,
  paymentUpiLink: true,
  paymentPhoneNumber: true,
  intlPaymentQrUrl: true,
  intlPaymentUpiLink: true,
  intlPaymentPhone: true,
  slot: true,
  status: true,
  _count: {
    select: {
      participants: true,
    },
  },
  organizer: {
    select: {
      name: true,
      username: true,
    },
  },
} as const;

/** Public enrollment bar — Current live cup (Slot A) or Tournament B (Slot B) with open registration. */
export async function resolveRegistrationEdition() {
  const live = await resolveCurrentEdition();

  // 1. Check if the current / live edition (Slot A) has registration open
  if (live?.id) {
    const liveEdition = await prisma.edition.findUnique({
      where: { id: live.id },
      select: registrationEditionSelect,
    });
    if (liveEdition && String(liveEdition.status).toUpperCase() === 'REGISTRATION_OPEN') {
      return liveEdition;
    }
  }

  // 2. Check slot B (or any next active edition) with open registration
  const notLive = live ? { NOT: { id: live.id } } : {};
  return prisma.edition.findFirst({
    where: {
      status: 'REGISTRATION_OPEN',
      ...notLive,
    },
    orderBy: { number: 'desc' },
    select: registrationEditionSelect,
  });
}

export async function resolveNextEdition() {
  const live = await resolveCurrentEdition();
  const notLive = live ? { NOT: { id: live.id } } : {};

  let next = await prisma.edition.findFirst({
    where: {
      slot: 'B',
      ...notLive,
    },
    orderBy: { number: 'desc' },
  });

  if (!next && live) {
    next = await prisma.edition.findFirst({
      where: {
        number: { gt: live.number },
        ...notLive,
      },
      orderBy: { number: 'asc' },
    });
  }

  return next;
}

export async function resolveEditionBySlotOrId(opts?: {
  slot?: string | null;
  editionId?: string | null;
}) {
  if (opts?.editionId) {
    const direct = await prisma.edition.findUnique({
      where: { id: opts.editionId },
    });
    if (direct) return direct;
  }

  const slotUpper = String(opts?.slot || '').trim().toUpperCase();
  if (slotUpper === 'B' || slotUpper === 'NEXT') {
    const next = await resolveNextEdition();
    if (next) return next;
  }

  return resolveCurrentEditionRecord();
}

export function isAdvancePlayEdition(
  edition: {
    slot?: string | null;
    dayDates?: string | null;
    tournamentStartDate?: Date | string | null;
    status?: string | null;
  } | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!edition) return false;
  const slotUpper = String(edition.slot || '').toUpperCase();
  if (slotUpper === 'B' || slotUpper === 'NEXT') return true;

  // For current edition (Slot A or active edition):
  // If Day 1 match window has not arrived yet, advance play is allowed!
  let day1DateStr: string | null = null;
  if (edition.dayDates) {
    try {
      const parsed = typeof edition.dayDates === 'string' ? JSON.parse(edition.dayDates) : edition.dayDates;
      if (parsed && typeof parsed === 'object' && parsed[1]) {
        day1DateStr = String(parsed[1]);
      }
    } catch {}
  }
  if (!day1DateStr && edition.tournamentStartDate) {
    const d = new Date(edition.tournamentStartDate);
    if (!isNaN(d.getTime())) {
      day1DateStr = d.toISOString().slice(0, 10);
    }
  }

  if (day1DateStr) {
    const prevDate = addDaysIsoDate(day1DateStr, -1);
    const startMs = new Date(`${prevDate}T20:00:00+05:30`).getTime();
    if (Number.isFinite(startMs) && nowMs < startMs) {
      return true;
    }
  }

  return false;
}

export async function resolvePlayerTournamentOptions(userId: string) {
  const live = await resolveCurrentEdition();
  const next = await resolveNextEdition();

  const [liveRecord, nextRecord] = await Promise.all([
    live
      ? prisma.edition.findUnique({
          where: { id: live.id },
          include: {
            participants: { where: { userId }, include: { team: { select: { id: true, name: true, tag: true } } } },
          },
        })
      : null,
    next
      ? prisma.edition.findUnique({
          where: { id: next.id },
          include: {
            participants: { where: { userId }, include: { team: { select: { id: true, name: true, tag: true } } } },
          },
        })
      : null,
  ]);

  const liveParticipant = liveRecord?.participants?.[0];
  const nextParticipant = nextRecord?.participants?.[0];

  const currentIsAdvance = isAdvancePlayEdition(liveRecord);

  return {
    currentTournament: liveRecord
      ? {
          id: liveRecord.id,
          number: liveRecord.number,
          title: liveRecord.title,
          slug: liveRecord.slug,
          slot: 'A' as const,
          status: liveRecord.status,
          totalDays: liveRecord.totalDays,
          isEnrolled: Boolean(liveParticipant),
          teamId: liveParticipant?.team?.id || null,
          teamName: liveParticipant?.team?.name || (currentIsAdvance ? 'TBD (Advance Play)' : null),
          teamTag: liveParticipant?.team?.tag || (currentIsAdvance ? 'TBD' : null),
          isAdvancePlay: currentIsAdvance,
        }
      : null,
    nextTournament: nextRecord
      ? {
          id: nextRecord.id,
          number: nextRecord.number,
          title: nextRecord.title,
          slug: nextRecord.slug,
          slot: 'B' as const,
          status: nextRecord.status,
          totalDays: nextRecord.totalDays,
          isEnrolled: Boolean(nextParticipant),
          teamId: nextParticipant?.team?.id || null,
          teamName: nextParticipant?.team?.name || 'TBD (Advance Play)',
          teamTag: nextParticipant?.team?.tag || 'TBD',
          isAdvancePlay: true as const,
        }
      : null,
  };
}

export function editionTitleNeedles(edition: { title: string; number: number; slug?: string | null }) {
  const needles = [edition.title.trim().toLowerCase()];
  if (edition.number) {
    needles.push(`edition ${edition.number}`, `#${edition.number}`);
  }
  const slug = String(edition.slug || '')
    .replace(/-/g, ' ')
    .trim()
    .toLowerCase();
  if (slug) needles.push(slug);
  return [...new Set(needles.filter((n) => n.length >= 3))];
}

export function youtubeTitleMatchesEdition(videoTitle: string, needles: string[]) {
  const t = String(videoTitle || '').toLowerCase();
  if (!t) return false;
  return needles.some((n) => t.includes(n));
}

export function dayNumberFromVideoTitle(title: string) {
  const m = String(title || '').match(/\bday\s*(\d{1,2})\b/i);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : 0;
}
