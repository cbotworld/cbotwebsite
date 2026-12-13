import { config } from '../config';
import AsyncStorage from '@react-native-async-storage/async-storage';

export function resolveMobileImageUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.replace(/[\r\n]+/g, '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  const base = config.websiteBaseUrl.replace(/\/+$/, '');
  if (trimmed.includes('/api/storage/')) {
    return `${base}/api/storage/${trimmed.split('/api/storage/')[1]}`;
  }
  if (trimmed.includes('/storage/v1/object/public/')) {
    return `${base}/api/storage/${trimmed.split('/storage/v1/object/public/')[1]}`;
  }
  if (trimmed.startsWith('api/storage/')) {
    return `${base}/${trimmed}`;
  }
  if (trimmed.startsWith('/')) {
    return `${base}${trimmed}`;
  }
  return trimmed;
}

export type MobileUser = {
  id: string;
  name: string;
  username?: string;
  role?: string;
  email?: string;
  bio?: string;
  city?: string;
  address?: string;
  pincode?: string;
  state?: string;
  country?: string;
  whatsApp?: string;
  age?: number | null;
  gender?: string;
  image?: string | null;
};

export type MobileTeam = {
  id: string;
  name: string;
  tag: string;
  logo?: string | null;
} | null;

export type MatchDetails = {
  matchId?: string;
  dayNumber: number;
  label: string;
  title: string;
  timeRange: string;
  editionId?: string | null;
  editionTitle: string;
  editionNumber: number;
  editionDescription?: string;
  editionRules?: string;
  editionTheme?: string;
  teamName: string;
  teamTag?: string;
  teamLogo: string | null;
  opponentName: string;
  opponentTag?: string;
  opponentLogo: string | null;
  scheduledTime: string | null;
  calendarDate?: string;
  endIso?: string | null;
  tableNumber: number;
  status: string;
  canGoLive: boolean;
  canPracticeGoLive?: boolean;
  canTieBreakGoLive?: boolean;
  lockedReason?: string | null;
  goLiveButtonText?: string | null;
  prerequisiteDay?: number | null;
  hasYoutube?: boolean;
  latestYoutubeUrl?: string | null;
  streamCount?: number;
  stageName?: string;
  myEvent?: {
    revealed: boolean;
    selected: boolean;
    name: string;
    format: string;
    myPlayers: string[];
    oppPlayers: string[];
    myScore: number | null;
    oppScore: number | null;
    result: 'WIN' | 'LOSS' | 'TIE' | 'WALKOVER' | null;
    eventPts: number;
    scoresReady: boolean;
  } | null;
};

type PlayerTeamView = {
  id: string;
  name: string;
  tag: string;
  logo?: string | null;
  kind: 'MAIN' | 'SPOC';
  isCaptain: boolean;
};

type Session = {
  token: string;
  user: MobileUser;
  team: MobileTeam;
  playerTeams?: PlayerTeamView[];
  captainDesks?: Array<{ id: string; name: string; tag: string; logo?: string | null; kind: 'MAIN' | 'SPOC' }>;
};

const SESSION_KEY = 'cbot.mobile.session';

let session: Session | null = null;

export function getSession() {
  return session;
}

async function persistSession(next: Session | null) {
  try {
    if (!next) {
      await AsyncStorage.removeItem(SESSION_KEY);
    } else {
      await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(next));
    }
  } catch {
    // Storage failures should not block login/logout.
  }
}

export function setSession(next: Session | null) {
  session = next;
  void persistSession(next);
}

export async function restoreSession() {
  if (session?.token) return session;
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (!parsed?.token || !parsed?.user) return null;
    session = parsed;
    return session;
  } catch {
    return null;
  }
}

export async function fetchAppVersion(opts: {
  currentVersion: string;
  currentBuild?: string;
  platform?: string;
} | string): Promise<{
  updateAvailable: boolean;
  latestVersion: string | null;
  latestBuild: string | null;
  currentVersion: string | null;
  currentBuild: string | null;
  storeUrl: string;
  platform: string;
}> {
  const currentVersionStr = typeof opts === 'string' ? opts : opts.currentVersion;
  const currentBuildStr = typeof opts === 'string' ? undefined : opts.currentBuild;
  const platformStr = typeof opts === 'string' ? undefined : opts.platform;

  const params = new URLSearchParams({
    current: currentVersionStr,
    ...(currentBuildStr ? { build: currentBuildStr } : {}),
    ...(platformStr ? { platform: platformStr } : {}),
  });
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/app-version?${params}`, {
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Could not check app version.');
  return {
    updateAvailable: Boolean(data.updateAvailable),
    latestVersion: data.latestVersion || data.latestBuild || null,
    latestBuild: data.latestBuild || null,
    currentVersion: data.currentVersion || currentVersionStr,
    currentBuild: data.currentBuild || currentBuildStr || null,
    storeUrl: data.storeUrl || 'https://play.google.com/store/apps/details?id=com.cbotworld',
    platform: data.platform || platformStr || 'android',
  };
}

export async function loginPlayer(username: string, pin: string) {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, pin }),
  });
  const data = await res.json();
  if (!data.success || !data.token || !data.user) {
    throw new Error(data.error || 'Invalid username or PIN.');
  }
  const user: MobileUser = {
    id: data.user.id,
    name: data.user.name || data.user.username || username,
    username: data.user.username,
    role: data.user.role,
    email: data.user.email || '',
    bio: data.user.bio || '',
    city: data.user.city || '',
    address: data.user.address || '',
    pincode: data.user.pincode || '',
    state: data.user.state || '',
    country: data.user.country || '',
    whatsApp: data.user.whatsApp || '',
    age: data.user.age ?? null,
    gender: data.user.gender || '',
    image: resolveMobileImageUrl(data.user.image),
  };
  const normalizedTeam = data.team
    ? { ...data.team, logo: resolveMobileImageUrl(data.team.logo) }
    : null;
  setSession({
    token: data.token,
    user,
    team: normalizedTeam,
    playerTeams: Array.isArray(data.playerTeams) ? data.playerTeams : [],
    captainDesks: Array.isArray(data.captainDesks) ? data.captainDesks : [],
  });
  return { user, team: normalizedTeam, token: data.token };
}

function authHeaders() {
  const current = getSession();
  if (!current?.token) throw new Error('Please log in.');
  return {
    Authorization: `Bearer ${current.token}`,
    'Content-Type': 'application/json',
  };
}

export const CONNECTION_ERROR_MESSAGE =
  'Internet connection issue. Please check your Wi-Fi or mobile data and try again.';

export function isConnectionError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    msg.includes('internet connection') ||
    msg.includes('network request failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('load failed') ||
    msg.includes('networkerror') ||
    msg.includes('offline') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound')
  );
}

async function safeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    throw new Error(CONNECTION_ERROR_MESSAGE);
  }
}

export const SESSION_EXPIRED_MESSAGE =
  'Your session has expired. Please log in again.';

export function isSessionExpiredError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return msg.includes('session has expired') || msg.includes('unauthorized');
}

function clearStaleSessionOnUnauthorized() {
  if (getSession()?.token) {
    setSession(null);
  }
}

async function readJson(res: Response) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    throw new Error(CONNECTION_ERROR_MESSAGE);
  }
  try {
    const parsed = JSON.parse(text);
    if (res.status === 401) {
      clearStaleSessionOnUnauthorized();
      if (!parsed?.error || parsed.error === 'Unauthorized') {
        parsed.error = SESSION_EXPIRED_MESSAGE;
      }
    }
    return parsed;
  } catch {
    if (res.status === 401) {
      clearStaleSessionOnUnauthorized();
      throw new Error(SESSION_EXPIRED_MESSAGE);
    }
    if (res.status >= 502 && res.status <= 504) {
      throw new Error(CONNECTION_ERROR_MESSAGE);
    }
    throw new Error(res.ok ? 'Invalid server response. Please try again.' : `Server error (${res.status}). Please try again.`);
  }
}

export type EditionStatsPayload = {
  wins: number;
  slams: number;
  averageBonuses: number;
  history?: Array<{ effectiveFrom: string; average: number }>;
  editionTitle?: string;
};

export type ProfilePayload = {
  user: MobileUser & {
    average?: number | null;
    target?: number | null;
    rating?: number | null;
    wins?: number;
    losses?: number;
    queenStrikes?: number;
    boardsWon?: number;
    isActivated?: boolean;
  };
  team: (MobileTeam & { isCaptain?: boolean; description?: string }) | null;
  editionStats?: EditionStatsPayload | null;
  targetHistory?: Array<{ dayNumber: number; effectiveFrom: string; target: number; changedAt: string }>;
  averageHistory?: Array<{ effectiveFrom: string; average: number }>;
};

export async function fetchProfile(): Promise<ProfilePayload> {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/profile`, { headers: authHeaders() });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load profile.');
  return {
    user: data.user ? { ...data.user, image: resolveMobileImageUrl(data.user.image) } : data.user,
    team: data.team ? { ...data.team, logo: resolveMobileImageUrl(data.team.logo) } : null,
    editionStats: data.editionStats || null,
    targetHistory: data.targetHistory || [],
    averageHistory: data.averageHistory || [],
  };
}

export async function saveProfile(fields: {
  bio?: string;
  address?: string;
  pincode?: string;
  city?: string;
  state?: string;
  country?: string;
  whatsApp?: string;
  email?: string;
  age?: number | null;
  gender?: string;
}): Promise<ProfilePayload> {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/profile`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify(fields),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to save profile.');
  const current = getSession();
  if (current && data.user) {
    setSession({
      ...current,
      user: { ...current.user, ...data.user },
      team: data.team || current.team,
    });
  }
  return { user: data.user, team: data.team || null };
}

export async function changePin(currentPin: string, newPin: string) {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/profile/pin`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ currentPin, newPin }),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to change PIN.');
  return data.message as string;
}

export type CombiMember = {
  id: string;
  name: string;
  username?: string;
  average?: number | null;
  target?: number | null;
  dayStats?: Record<string, {
    score: number | null;
    slams: number | null;
    boards?: Array<{ score?: number; slams?: number }>;
    average: number;
    hasAvgBonus: boolean | null;
    missingPrior?: boolean;
  }>;
};
export type CombiRoundMeta = { index: number; format: string; name: string; slots: number };
export type CombiDay = {
  dayNumber: number;
  calendarDate: string;
  cutoffIso: string | null;
  revealed?: boolean;
  locked: boolean;
  canEditScores?: boolean;
  submittedAt: string | null;
  rounds: Array<{ name?: string; players?: string[]; playerIds?: string[] }>;
  opponent?: {
    id: string;
    name: string;
    tag: string;
    logo?: string | null;
    captainName?: string | null;
  } | null;
  events?: Array<{
    index: number;
    name: string;
    format: string;
    myPlayers: string;
    opponentPlayers: string;
  }>;
};
export type CaptainDesk = {
  id: string;
  name: string;
  tag: string;
  logo?: string | null;
  kind: 'MAIN' | 'SPOC';
};

export type CombisPayload = {
  canEdit: boolean;
  warning?: string;
  isSpocTeam?: boolean;
  captainDesks?: CaptainDesk[];
  team: { id: string; name: string; tag: string; logo?: string | null; captainName?: string | null; kind?: 'MAIN' | 'SPOC' } | null;
  members: CombiMember[];
  roundsMeta: CombiRoundMeta[];
  days: CombiDay[];
};

export type ChannelVideo = {
  id: string;
  dayNumber: number;
  playerName: string;
  playerUsername?: string | null;
  teamName: string;
  teamTag?: string | null;
  teamLogo?: string | null;
  status: string;
  isLive: boolean;
  youtubeUrl: string | null;
  youtubeVideoId?: string | null;
  thumbnailUrl?: string | null;
  title: string;
  recordedAt?: string | null;
  channelIndex?: number;
  channelTitle?: string;
};

export async function fetchChannelVideos(opts?: { player?: string; day?: number | 'ALL' | null }): Promise<{
  videos: ChannelVideo[];
  days: number[];
  edition?: { id: string; title: string; number: number } | null;
}> {
  const params = new URLSearchParams();
  if (opts?.player) params.set('player', opts.player);
  if (opts?.day && opts.day !== 'ALL') params.set('day', String(opts.day));
  const qs = params.toString();
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/videos${qs ? `?${qs}` : ''}`, {
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load videos.');
  return {
    videos: Array.isArray(data.videos) ? data.videos : [],
    days: Array.isArray(data.days) ? data.days : [],
    edition: data.edition || null,
  };
}

export type PublicCombiEvent = {
  index: number;
  name: string;
  format: string;
  leftPlayers: string;
  rightPlayers: string;
};

export type PublicCombiMatch = {
  team1: { id: string; name: string; tag: string; logo?: string | null; captainName?: string | null };
  team2: { id: string; name: string; tag: string; logo?: string | null; captainName?: string | null };
  events: PublicCombiEvent[];
};

export type PublicCombiDay = {
  dayNumber: number;
  calendarDate: string;
  cutoffIso: string | null;
  revealed: boolean;
  title: string;
  matches: PublicCombiMatch[];
};

export async function fetchPublicCombis(): Promise<{ days: PublicCombiDay[] }> {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/combis/public?t=${Date.now()}`, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load combis.');
  const days = (Array.isArray(data.days) ? data.days : []).map((day: any) => ({
    ...day,
    matches: (Array.isArray(day.matches) ? day.matches : []).map((m: any) => ({
      ...m,
      team1: m.team1 ? { ...m.team1, logo: resolveMobileImageUrl(m.team1.logo) } : m.team1,
      team2: m.team2 ? { ...m.team2, logo: resolveMobileImageUrl(m.team2.logo) } : m.team2,
    })),
  }));
  return { days };
}

export type StandingsPayload = {
  edition: { id: string; title: string; number: number } | null;
  blocks: any[];
  players: any[];
  placement: any[];
  stages: any[];
};

export async function fetchStandings(): Promise<StandingsPayload> {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/standings?t=${Date.now()}`, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load standings.');
  return {
    edition: data.edition || null,
    blocks: Array.isArray(data.blocks) ? data.blocks : [],
    players: Array.isArray(data.players) ? data.players : [],
    placement: Array.isArray(data.placement) ? data.placement : [],
    stages: Array.isArray(data.stages) ? data.stages : [],
  };
}

export async function fetchCombis(opts?: { teamId?: string; desk?: 'MAIN' | 'SPOC' }): Promise<CombisPayload> {
  const params = new URLSearchParams();
  if (opts?.teamId) params.set('teamId', opts.teamId);
  if (opts?.desk) params.set('desk', opts.desk);
  const qs = params.toString();
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/combis${qs ? `?${qs}` : ''}`, { headers: authHeaders() });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load combis.');
  return {
    ...data,
    team: data.team ? { ...data.team, logo: resolveMobileImageUrl(data.team.logo) } : data.team,
    days: (Array.isArray(data.days) ? data.days : []).map((day: any) => ({
      ...day,
      opponent: day.opponent ? { ...day.opponent, logo: resolveMobileImageUrl(day.opponent.logo) } : day.opponent,
    })),
    members: Array.isArray(data.members) ? data.members : [],
    roundsMeta: Array.isArray(data.roundsMeta) ? data.roundsMeta : [],
    captainDesks: Array.isArray(data.captainDesks) ? data.captainDesks : [],
  };
}

export async function saveCombi(
  dayNumber: number,
  rounds: Array<{ name: string; players: string[]; playerIds: string[] }>,
  teamId?: string,
) {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/combis`, {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ dayNumber, rounds, teamId }),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to save combi.');
  return data;
}

export type TournamentRef = {
  id: string;
  number: number;
  title: string;
  slug: string;
  slot: 'A' | 'B';
  status: string;
  totalDays: number;
  isEnrolled: boolean;
  teamId?: string | null;
  teamName?: string | null;
  teamTag?: string | null;
  isAdvancePlay?: boolean;
};

export type TournamentOptions = {
  currentTournament: TournamentRef | null;
  nextTournament: TournamentRef | null;
  activeSlot: 'A' | 'B';
};

export async function fetchPlayerSchedule(opts?: {
  teamId?: string;
  view?: 'MAIN' | 'SPOC';
  editionSlot?: 'A' | 'B';
  editionId?: string;
}) {
  const current = getSession();
  if (!current?.token) {
    throw new Error('Please log in.');
  }
  const params = new URLSearchParams();
  if (opts?.teamId) params.set('teamId', opts.teamId);
  if (opts?.view) params.set('view', opts.view);
  if (opts?.editionSlot) params.set('editionSlot', opts.editionSlot);
  params.set('t', String(Date.now()));
  const qs = params.toString();
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/schedule?${qs}`, {
    headers: {
      Authorization: `Bearer ${current.token}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
    },
  });
  const data = await readJson(res);
  if (!data.success) {
    throw new Error(data.error || 'Failed to load schedule.');
  }
  const matches: MatchDetails[] = (data.days || []).map((day: any) => ({
    matchId: `day-${day.dayNumber}`,
    dayNumber: day.dayNumber,
    label: day.label || `Day ${day.dayNumber}`,
    title: day.title || '',
    timeRange: day.timeRange || '',
    editionId: day.editionId || data.edition?.id || null,
    editionTitle: day.editionTitle || data.team?.name || 'CBOT Live Edition',
    editionNumber: day.editionNumber ?? data.editionNumber ?? 0,
    editionDescription: day.editionDescription || '',
    editionRules: day.editionRules || '',
    editionTheme: day.editionTheme || '',
    teamName: day.teamName,
    teamTag: day.teamTag,
    teamLogo: resolveMobileImageUrl(day.teamLogo || data.team?.logo),
    opponentName: day.opponentName,
    opponentTag: day.opponentTag,
    opponentLogo: resolveMobileImageUrl(day.opponentLogo),
    scheduledTime: day.startIso || null,
    calendarDate: day.calendarDate,
    endIso: day.endIso || null,
    tableNumber: day.tableNumber || 1,
    status: day.status === 'live' ? 'LIVE' : day.status === 'completed' ? 'COMPLETED' : 'SCHEDULED',
    canGoLive: Boolean(day.canGoLive),
    canPracticeGoLive: day.canPracticeGoLive !== false,
    canTieBreakGoLive: day.canTieBreakGoLive !== false,
    lockedReason: day.lockedReason || null,
    goLiveButtonText: day.goLiveButtonText || null,
    prerequisiteDay: typeof day.prerequisiteDay === 'number' ? day.prerequisiteDay : null,
    hasYoutube: Boolean(day.hasYoutube),
    latestYoutubeUrl: day.latestYoutubeUrl || null,
    streamCount: typeof day.streamCount === 'number' ? day.streamCount : 0,
    stageName: day.stageName || day.stageLabel || day.title || '',
    myEvent: day.myEvent || null,
  }));
  return {
    matches,
    team: (data.team || current.team) as MobileTeam,
    warning: (data.warning as string | undefined) || undefined,
    currentDay: typeof data.currentDay === 'number' ? data.currentDay : undefined,
    playableUntilDay: typeof data.playableUntilDay === 'number' ? data.playableUntilDay : undefined,
    playerTeams: Array.isArray(data.playerTeams) ? data.playerTeams : current.playerTeams || [],
    captainDesks: Array.isArray(data.captainDesks) ? data.captainDesks : current.captainDesks || [],
    tournamentOptions: data.tournamentOptions as TournamentOptions | undefined,
  };
}

export type EliteSponsor = {
  id: string;
  name: string;
  logoUrl: string;
  websiteUrl?: string;
  posterUrl?: string;
  layout: 'round' | 'rect';
  accent: 'emerald' | 'rose' | 'sky' | 'amber';
  sortOrder: number;
};

export type EliteSponsorsPayload = {
  sectionBadge: string;
  sectionTitle: string;
  eliteSponsors: EliteSponsor[];
};

export type DayScoreInfo = {
  success: boolean;
  scores: Array<{
    dayNumber: number;
    score: number;
    slams: number;
    boards?: Array<{ score?: number; slams?: number }>;
  }>;
  days?: Array<{ dayNumber: number; windowOpen: boolean; windowReason: string | null; submitted: boolean }>;
  eligibleDay?: number | null;
  maxDay?: number;
  windowOpen?: boolean;
  windowReason?: string | null;
  published?: boolean;
  publishedDays?: Array<{ dayNumber: number; published: boolean }>;
  cutoffIso?: string;
  editionTitle?: string;
  target?: number | null;
  error?: string;
};

export async function fetchPlayerScores(opts?: { slot?: 'A' | 'B'; editionId?: string }): Promise<DayScoreInfo> {
  const params = new URLSearchParams();
  if (opts?.slot) params.set('slot', opts.slot);
  if (opts?.editionId) params.set('editionId', opts.editionId);
  const qs = params.toString();
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/scores${qs ? `?${qs}` : ''}`, {
    headers: authHeaders(),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load scores.');
  return data as DayScoreInfo;
}

export async function submitPlayerDayScore(
  dayNumber: number,
  boards: Array<{ score: number; slams: number }>,
  opts?: { slot?: 'A' | 'B'; editionId?: string },
) {
  const total = boards.reduce((s, b) => s + b.score, 0);
  const slams = boards.reduce((s, b) => s + b.slams, 0);
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/scores`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      dayNumber,
      score: total,
      slams,
      boards,
      slot: opts?.slot,
      editionId: opts?.editionId,
    }),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to save score.');
  return data;
}

export async function submitTeamDayScores(
  dayNumber: number,
  rows: Array<{ userId: string; score?: number; slams?: number; boards: Array<{ score: number; slams: number }> }>,
  teamId?: string,
) {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/scores`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      dayNumber,
      teamId,
      rows: rows.map((r) => ({
        userId: r.userId,
        boards: r.boards,
        score: r.score ?? r.boards.reduce((s, b) => s + b.score, 0),
        slams: r.slams ?? r.boards.reduce((s, b) => s + b.slams, 0),
      })),
    }),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to save team scores.');
  return data;
}

export async function fetchEliteSponsors(): Promise<EliteSponsorsPayload> {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/sponsors`, {
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to load sponsors.');
  return {
    sectionBadge: typeof data.sectionBadge === 'string' ? data.sectionBadge : 'Official Elite Sponsors',
    sectionTitle: typeof data.sectionTitle === 'string' ? data.sectionTitle : '',
    eliteSponsors: Array.isArray(data.eliteSponsors) ? data.eliteSponsors : [],
  };
}

export async function deleteAccount(username: string, pin: string): Promise<string> {
  const res = await safeFetch(`${config.websiteBaseUrl}/api/mobile/account/delete`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ username, pin }),
  });
  const data = await readJson(res);
  if (!data.success) throw new Error(data.error || 'Failed to delete account.');
  return String(data.message || 'Account permanently deleted.');
}

export async function sendEmailOtp(email: string, name: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.appApiKey) headers['X-App-Key'] = config.appApiKey;

  const res = await safeFetch(`${config.websiteBaseUrl}/api/auth/send-otp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, name }),
  });
  const data = await res.json().catch(() => ({ success: false, error: 'Network error or invalid server response.' }));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Failed to send verification OTP.');
  }
  return data;
}

export async function verifyEmailOtp(payload: {
  email: string;
  otp: string;
  name: string;
  mobile: string;
  pin: string;
}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.appApiKey) headers['X-App-Key'] = config.appApiKey;

  const res = await safeFetch(`${config.websiteBaseUrl}/api/auth/verify-otp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ success: false, error: 'Network error or invalid server response.' }));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Invalid OTP verification code.');
  }
  if (data.token && data.user) {
    setSession({
      token: data.token,
      user: data.user,
      team: null,
    });
  }
  return data;
}
