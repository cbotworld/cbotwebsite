import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { userFromBearer } from '@/lib/mobile-session';
import { mobileCorsHeaders } from '@/lib/mobile-cors';
import { listCaptainDesks, resolveEditionAndTeam } from '@/lib/mobile-team';
import { stageConfigKey } from '@/lib/tournament-stages';
import {
  isSpocExhibitionTeam,
  spocEventFormatsFromStage,
  spocExhibitionStage,
  spocMatchDaysForTeam,
} from '@/lib/spoc-teams';
import {
  combiCutoffIso,
  isCombiSubmissionLocked,
  combiCalendarDate,
} from '@/lib/combi-cutoff';
import { ensureOfficialDayDates } from '@/lib/edition-day-dates';
import { averageForDay, logsForUser } from '@/lib/player-average';
import { hasSubmittedPriorDays, previewAvgBonus, previewTargetBonus } from '@/lib/day-scoring';
import { combiRoundLabel, slotsForCombiFormat } from '@/lib/combi-round-label';
import { gradingSettingKey } from '@/lib/grading';
import { extractGradeAndTargetMaps } from '@/lib/actions/playerScoreActions';
import { memoryCache } from '@/lib/memory-cache';
import { toStorageProxyUrl } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return NextResponse.json({}, { headers: mobileCorsHeaders });
}

function slotsForFormat(fmt: string) {
  return slotsForCombiFormat(fmt);
}

function roundLabel(formats: string[], index: number) {
  return combiRoundLabel(formats, index);
}

function canEditCombis(role: string | undefined, teamCaptainId: string | null | undefined, userId: string) {
  if (role === 'ORGANIZER' || role === 'SUPER_ADMIN') return true;
  return Boolean(teamCaptainId && teamCaptainId === userId);
}

function parseLineups(raw?: string | null) {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, { rounds?: any[]; submittedAt?: string }>;
  } catch {
    return {};
  }
}

function parseDayDates(raw?: string | null) {
  if (!raw) return {} as Record<string, string>;
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function playersLabel(round: any, fallback = 'NA') {
  if (!round) return fallback;
  if (Array.isArray(round.players) && round.players.length > 0) {
    const names = round.players.map((p: any) => String(p || '').trim()).filter(Boolean);
    if (names.length) return names.join(', ');
  }
  return fallback;
}

async function loadFullTeam(teamId: string) {
  return prisma.team.findUnique({
    where: { id: teamId },
    include: {
      captain: { select: { id: true, name: true, username: true, average: true, target: true } },
      members: { include: { user: { select: { id: true, name: true, username: true, role: true, average: true, target: true } } } },
      spocMembers: { include: { user: { select: { id: true, name: true, username: true, role: true, average: true, target: true } } } },
    },
  });
}

async function loadStageConfig(editionId: string | undefined) {
  if (!editionId) return { stages: [] as any[] };
  const setting = await prisma.systemSetting.findUnique({ where: { key: stageConfigKey(editionId) } });
  if (!setting?.value) return { stages: [] as any[] };
  try {
    return JSON.parse(setting.value) as { stages?: any[] };
  } catch {
    return { stages: [] as any[] };
  }
}

async function loadStagePairings(editionId: string | undefined, spocOnly = false) {
  const config = await loadStageConfig(editionId);
  const stages = config.stages || [];
  const source = spocOnly
    ? stages.filter((stage: any) => stage.kind === 'SPOC_EXHIBITION')
    : stages.filter((stage: any) => stage.kind !== 'SPOC_EXHIBITION');

  return source.flatMap((stage: any) =>
    (stage.matchPairings || []).map((p: any) => ({
      dayNumber: Number(p.dayNumber) || 0,
      team1Id: p.team1Id,
      team2Id: p.team2Id,
      team1Name: p.team1Name,
      team2Name: p.team2Name,
    })),
  );
}

export async function GET(request: NextRequest) {
  try {
    const user = await userFromBearer(request);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers: mobileCorsHeaders });
    }

    const preview = await resolveEditionAndTeam(user.id);
    const requestedTeamId = (request.nextUrl.searchParams.get('teamId') || '').trim() || undefined;
    const requestedDesk = (request.nextUrl.searchParams.get('desk') || '').trim().toUpperCase();
    const captainDesks = await listCaptainDesks(user.id, preview.edition?.id);
    const deskTeamId =
      requestedTeamId ||
      (requestedDesk === 'SPOC'
        ? captainDesks.find((d) => d.kind === 'SPOC')?.id
        : requestedDesk === 'MAIN'
          ? captainDesks.find((d) => d.kind === 'MAIN')?.id
          : captainDesks.find((d) => d.kind === 'MAIN')?.id || captainDesks[0]?.id);

    const { edition, team: baseTeam } = await resolveEditionAndTeam(user.id, {
      teamId: deskTeamId,
    });
    if (!baseTeam) {
      return NextResponse.json(
        {
          success: true,
          canEdit: false,
          warning: 'Your account is not assigned to a team yet.',
          team: null,
          members: [],
          roundFormats: [],
          roundsMeta: [],
          days: [],
        },
        { headers: mobileCorsHeaders },
      );
    }

    const team = await loadFullTeam(baseTeam.id);
    if (!team) {
      return NextResponse.json(
        { success: true, canEdit: false, warning: 'Team not found.', team: null, members: [], roundsMeta: [], days: [] },
        { headers: mobileCorsHeaders },
      );
    }

    const isSpocTeam = isSpocExhibitionTeam(team);
    const stageConfig = await loadStageConfig(edition?.id);
    const spocStage = spocExhibitionStage(stageConfig.stages);

    const formats: string[] = isSpocTeam
      ? spocEventFormatsFromStage(spocStage)
      : edition?.patterns?.map((bp) => bp.matchFormat || 'SINGLES').filter(Boolean) || [];
    const roundFormats = formats.length
      ? formats
      : isSpocTeam
        ? ['SINGLES', 'DOUBLES', 'SINGLES']
        : ['SINGLES', 'SINGLES', 'SINGLES', 'SINGLES', 'SINGLES'];
    const dayDates = parseDayDates(edition?.dayDates);
    const saved = parseLineups(team.savedLineups);
    const totalDays = edition?.totalDays || 10;
    const now = Date.now();

    const memberMap = new Map<string, { id: string; name: string; username?: string; average?: number | null; target?: number | null }>();
    if (team.captain) {
      memberMap.set(team.captain.id, {
        id: team.captain.id,
        name: team.captain.name || team.captain.username || 'Captain',
        username: team.captain.username,
        average: team.captain.average,
        target: team.captain.target,
      });
    }
    const roster = isSpocTeam ? team.spocMembers : team.members;
    for (const m of roster) {
      if (!m.user) continue;
      memberMap.set(m.user.id, {
        id: m.user.id,
        name: m.user.name || m.user.username || 'Player',
        username: m.user.username,
        average: m.user.average,
        target: m.user.target,
      });
    }

    const roundsMeta = roundFormats.map((format, index) => ({
      index,
      format,
      name: roundLabel(roundFormats, index),
      slots: slotsForFormat(format),
    }));

    const editionTeams = edition?.id
      ? await prisma.team.findMany({
          where: { editionId: edition.id },
          select: {
            id: true,
            name: true,
            tag: true,
            logo: true,
            savedLineups: true,
            captain: { select: { name: true, username: true } },
          },
        })
      : [];
    const teamsById = new Map(editionTeams.map((t) => [t.id, t]));
    const teamsByName = new Map(editionTeams.map((t) => [t.name.toUpperCase().trim(), t]));
    const pairings = await loadStagePairings(edition?.id, isSpocTeam);
    const opponentByDay = new Map<number, (typeof editionTeams)[number]>();
    const myNameUpper = team.name.toUpperCase().trim();

    for (const p of pairings) {
      if (!p.dayNumber) continue;
      const t1Name = (p.team1Name || teamsById.get(p.team1Id || '')?.name || '').toUpperCase().trim();
      const t2Name = (p.team2Name || teamsById.get(p.team2Id || '')?.name || '').toUpperCase().trim();
      let opp: (typeof editionTeams)[number] | undefined;
      if (p.team1Id === team.id || t1Name === myNameUpper) {
        opp = (p.team2Id && teamsById.get(p.team2Id)) || teamsByName.get(t2Name);
      } else if (p.team2Id === team.id || t2Name === myNameUpper) {
        opp = (p.team1Id && teamsById.get(p.team1Id)) || teamsByName.get(t1Name);
      }
      if (opp) opponentByDay.set(p.dayNumber, opp);
    }

    const spocScheduledDays = isSpocTeam
      ? spocMatchDaysForTeam(team.id, stageConfig.stages, teamsById).map((d) => d.dayNumber)
      : [];

    const dayNumbers = isSpocTeam
      ? (spocScheduledDays.length ? spocScheduledDays : [])
      : Array.from({ length: totalDays }, (_, i) => i + 1);

    const canEdit = canEditCombis(user.role, team.captainId, user.id);
    const memberIds = Array.from(memberMap.keys());
    const [scoreRows, avgLogs, targetLogs, gradingSetting, editionParticipants] = canEdit && memberIds.length && edition?.id
      ? await Promise.all([
          prisma.playerDayScore.findMany({
            where: { editionId: edition.id, userId: { in: memberIds } },
            select: { userId: true, dayNumber: true, score: true, slams: true, boards: true },
          }),
          prisma.playerAverageLog.findMany({
            where: { editionId: edition.id, userId: { in: memberIds } },
            select: { userId: true, average: true, effectiveFrom: true },
          }),
          prisma.playerTargetLog.findMany({
            where: { editionId: edition.id, userId: { in: memberIds } },
            orderBy: { effectiveFrom: 'desc' },
            select: { userId: true, target: true },
          }),
          prisma.systemSetting.findUnique({ where: { key: gradingSettingKey(edition.id) } }),
          prisma.editionParticipant.findMany({
            where: { editionId: edition.id, userId: { in: memberIds } },
            select: { userId: true, category: true },
          }),
        ])
      : [[], [], [], null, []];

    const { userGradeMap, userTargetMap } = await extractGradeAndTargetMaps(gradingSetting, editionParticipants, targetLogs, []);
    for (const [userId, member] of memberMap.entries()) {
      if (userTargetMap.has(userId)) {
        member.target = userTargetMap.get(userId)!;
      }
      if (userGradeMap.has(userId)) {
        (member as any).grade = userGradeMap.get(userId)!;
      }
    }

    const daysSubmitted = new Map<string, number[]>();
    const scoreByUserDay = new Map<string, { score: number; slams: number; boards: unknown }>();
    for (const row of scoreRows) {
      const list = daysSubmitted.get(row.userId) || [];
      list.push(row.dayNumber);
      daysSubmitted.set(row.userId, list);
      scoreByUserDay.set(`${row.userId}:${row.dayNumber}`, {
        score: row.score,
        slams: row.slams,
        boards: Array.isArray(row.boards) ? row.boards : [],
      });
    }
    const members = Array.from(memberMap.values()).map((m) => {
      const dayStats: Record<string, {
        score: number | null;
        slams: number | null;
        boards: unknown[];
        average: number;
        target: number;
        hasAvgBonus: boolean | null;
        missingPrior: boolean;
      }> = {};
      if (canEdit) {
        for (const dayNumber of dayNumbers) {
          const calendarDate = combiCalendarDate(dayNumber, dayDates);
          const average = averageForDay(logsForUser(avgLogs, m.id), calendarDate, m.average || 0);
          const target = userTargetMap.get(m.id) ?? (m.target !== undefined && m.target !== null ? Number(m.target) : 0);
          const row = scoreByUserDay.get(`${m.id}:${dayNumber}`);
          dayStats[String(dayNumber)] = {
            score: row?.score ?? null,
            slams: row?.slams ?? null,
            boards: Array.isArray(row?.boards) ? row.boards : [],
            average,
            target,
            hasAvgBonus: previewTargetBonus(row?.score ?? null, target),
            missingPrior: false,
          };
        }
      }
      return { ...m, dayStats };
    });
    const days = dayNumbers.map((dayNumber) => {
      const calendarDate = combiCalendarDate(dayNumber, dayDates);
      const cutoffIso = combiCutoffIso(dayNumber, dayDates);
      const revealed = now >= new Date(cutoffIso).getTime();
      const entry = saved[String(dayNumber)] || saved[dayNumber as any];
      const showMine = revealed || canEdit;
      const myRounds = showMine ? entry?.rounds || [] : [];

      const oppTeam = opponentByDay.get(dayNumber) || null;
      const oppSaved = oppTeam ? parseLineups(oppTeam.savedLineups) : {};
      const oppEntry = oppSaved[String(dayNumber)] || oppSaved[dayNumber as any];
      // Opponent lineup only after public reveal (same rule as website)
      const showOpp = Boolean(revealed && oppTeam);
      const oppRounds = showOpp ? oppEntry?.rounds || [] : [];

      const eventCount = Math.max(roundsMeta.length, myRounds.length, oppRounds.length);
      const events = Array.from({ length: eventCount }, (_, idx) => {
        const meta = roundsMeta[idx];
        const myRound = myRounds[idx];
        const oppRound = oppRounds[idx];
        const format = meta?.format || myRound?.format || 'SINGLES';
        const name = meta?.name || myRound?.name || oppRound?.name || `Event ${idx + 1}`;
        return {
          index: idx,
          name,
          format,
          myPlayers: showMine ? playersLabel(myRound, revealed ? 'NA' : '—') : '—',
          opponentPlayers: showOpp ? playersLabel(oppRound, 'NA') : revealed ? 'NA' : 'Locked until 9:30 PM IST',
        };
      });

      return {
        dayNumber,
        calendarDate,
        cutoffIso,
        revealed,
        locked: revealed,
        canEditScores: canEdit && !revealed,
        submittedAt: showMine ? entry?.submittedAt || null : null,
        rounds: myRounds,
        isSpocExhibition: isSpocTeam,
        opponent: oppTeam
          ? {
              id: oppTeam.id,
              name: oppTeam.name,
              tag: oppTeam.tag,
              logo: toStorageProxyUrl(oppTeam.logo, true) || null,
              captainName: oppTeam.captain?.name || oppTeam.captain?.username || null,
            }
          : null,
        opponentSubmittedAt: showOpp ? oppEntry?.submittedAt || null : null,
        opponentRounds: oppRounds,
        events,
      };
    }).filter((day) => canEdit || day.revealed);

    return NextResponse.json(
      {
        success: true,
        canEdit,
        isSpocTeam,
        captainDesks,
        team: {
          id: team.id,
          name: team.name,
          tag: team.tag,
          logo: toStorageProxyUrl(team.logo, true) || null,
          captainName: team.captain?.name || team.captain?.username || null,
          kind: isSpocTeam ? 'SPOC' : 'MAIN',
        },
        members,
        roundFormats,
        roundsMeta,
        days,
      },
      { headers: mobileCorsHeaders },
    );
  } catch (error: any) {
    console.error('Mobile combis GET:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Server error.' },
      { status: 500, headers: mobileCorsHeaders },
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await userFromBearer(request);
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401, headers: mobileCorsHeaders });
    }

    const body = await request.json().catch(() => ({}));
    const requestedTeamId = typeof body.teamId === 'string' ? body.teamId.trim() : undefined;
    const { edition, team } = await resolveEditionAndTeam(user.id, { teamId: requestedTeamId });
    if (!team) {
      return NextResponse.json({ success: false, error: 'No team found.' }, { status: 404, headers: mobileCorsHeaders });
    }
    if (!canEditCombis(user.role, team.captainId, user.id)) {
      return NextResponse.json(
        { success: false, error: 'Only the team captain can submit combis.' },
        { status: 403, headers: mobileCorsHeaders },
      );
    }

    const dayNumber = Number(body.dayNumber);
    const rounds = Array.isArray(body.rounds) ? body.rounds : [];
    if (!dayNumber || rounds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'dayNumber and rounds are required.' },
        { status: 400, headers: mobileCorsHeaders },
      );
    }

    if (team.teamType === 'SPOC_EXHIBITION') {
      const full = await prisma.team.findUnique({
        where: { id: team.id },
        include: { spocMembers: { select: { userId: true } } },
      });
      const allowed = new Set((full?.spocMembers || []).map((m) => m.userId));
      if (team.captainId) allowed.add(team.captainId);
      const invalid = rounds
        .flatMap((r: any) => (r.playerIds || []).filter(Boolean))
        .find((pid: string) => !allowed.has(pid));
      if (invalid) {
        return NextResponse.json(
          { success: false, error: 'Spoc combi can only include players from your Spoc exhibition roster.' },
          { status: 400, headers: mobileCorsHeaders },
        );
      }
    }

    const scheduledEdition = await ensureOfficialDayDates(edition);
    const editionDayDates = (scheduledEdition as any)?.dayDates ?? null;

    if (isCombiSubmissionLocked(dayNumber, editionDayDates)) {
      const dateStr = combiCalendarDate(dayNumber, editionDayDates);
      return NextResponse.json(
        {
          success: false,
          error: `Submissions for Day ${dayNumber} closed at 9:30 PM IST on ${dateStr}. This combi is locked.`,
        },
        { status: 400, headers: mobileCorsHeaders },
      );
    }

    let lineupsObj: any = {};
    if (team.savedLineups) {
      try {
        lineupsObj = JSON.parse(team.savedLineups);
      } catch {}
    }

    const submittedAt =
      typeof body.submittedAt === 'string' && body.submittedAt.trim()
        ? body.submittedAt.trim()
        : `${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST`;

    lineupsObj[dayNumber] = { rounds, submittedAt };

    await prisma.team.update({
      where: { id: team.id },
      data: { savedLineups: JSON.stringify(lineupsObj) },
    });

    memoryCache.invalidate('current_edition_combis');
    memoryCache.invalidate('mobile_public_combis');
    memoryCache.invalidate('edition_schedule_ctx_');

    return NextResponse.json({ success: true, submittedAt }, { headers: mobileCorsHeaders });
  } catch (error: any) {
    console.error('Mobile combis PUT:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to save combi.' },
      { status: 500, headers: mobileCorsHeaders },
    );
  }
}
