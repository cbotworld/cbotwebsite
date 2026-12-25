import { prisma } from '@/lib/prisma';
import { getWebsiteCmsSite } from '@/lib/website-cms-site';

export const DEFAULT_GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
export const DEFAULT_GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';

export type CreateBroadcastResult = {
  broadcastId: string;
  streamId: string;
  ingestionAddress: string;
  streamName: string;
  watchUrl: string;
  title: string;
  channelIndex?: number;
  channelTitle?: string;
};

export type YouTubeChannelConfig = {
  channelIndex: number;
  label: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  channelTitle?: string;
  channelId?: string;
};

export function isYouTubeQuotaOrLimitError(error: any): boolean {
  if (!error) return false;
  const reason = String(error?.error?.errors?.[0]?.reason || error?.reason || '').toLowerCase();
  const message = String(error?.error?.message || error?.message || '').toLowerCase();
  const code = error?.error?.code || error?.status || error?.code;

  if (code === 403 || code === 429) return true;
  if (
    reason.includes('quota') ||
    reason.includes('limit') ||
    reason.includes('rate') ||
    reason.includes('exceed') ||
    reason.includes('forbidden') ||
    reason.includes('liveschedulingdisabled') ||
    reason.includes('livestreamingnotenabled') ||
    reason.includes('concurrentbroadcastsexceedlimit') ||
    reason.includes('userbroadcastsexceedlimit') ||
    reason.includes('userrequestsexceedratelimit')
  ) {
    return true;
  }
  if (
    message.includes('quota') ||
    message.includes('limit') ||
    message.includes('exceeded') ||
    message.includes('too many') ||
    message.includes('rate limit') ||
    message.includes('not enabled for live')
  ) {
    return true;
  }
  return false;
}

function youtubeError(payload: any, fallback: string): never {
  const reason = payload?.error?.errors?.[0]?.reason;
  const message = payload?.error?.message || fallback;

  let friendlyMessage = message;
  if (reason === 'concurrentBroadcastsExceedLimit') {
    friendlyMessage =
      'Too many live streams are active on the CBOT channel right now. Please wait a few minutes and try again.';
  } else if (reason === 'userBroadcastsExceedLimit') {
    friendlyMessage =
      'Too many active or scheduled broadcasts on the CBOT channel. End old streams first or try again shortly.';
  } else if (reason === 'userRequestsExceedRateLimit' || reason === 'rateLimitExceeded') {
    friendlyMessage =
      'Multiple players are going live at the same time. Please wait 2–5 minutes and tap Go Live again.';
  } else if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
    friendlyMessage =
      'YouTube daily API quota is full for today. Please contact the organizer.';
  }

  const err: any = new Error(friendlyMessage);
  err.error = payload?.error;
  err.reason = reason;
  err.code = payload?.error?.code;
  throw err;
}

export async function getAllConfiguredYouTubeChannels(): Promise<YouTubeChannelConfig[]> {
  const settings = await prisma.systemSetting.findMany({
    where: {
      key: {
        in: [
          'youtube_refresh_token',
          'youtube_channel_1_title',
          'youtube_channel_1_id',
          'youtube_client_id_1',
          'youtube_client_secret_1',
          'youtube_refresh_token_2',
          'youtube_channel_2_title',
          'youtube_channel_2_id',
          'youtube_client_id_2',
          'youtube_client_secret_2',
          'youtube_refresh_token_3',
          'youtube_channel_3_title',
          'youtube_channel_3_id',
          'youtube_client_id_3',
          'youtube_client_secret_3',
        ],
      },
    },
  });
  const settingsMap = new Map(settings.map((s) => [s.key, s.value]));

  const defaultClientId = process.env.GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID;
  const defaultClientSecret = process.env.GOOGLE_CLIENT_SECRET || DEFAULT_GOOGLE_CLIENT_SECRET;

  const ch1ClientId = settingsMap.get('youtube_client_id_1') || defaultClientId;
  const ch1ClientSecret = settingsMap.get('youtube_client_secret_1') || defaultClientSecret;

  const specs: Array<{
    channelIndex: 1 | 2 | 3;
    label: string;
    refreshToken: string;
    clientId: string;
    clientSecret: string;
    channelTitle: string;
    channelId: string;
  }> = [
    {
      channelIndex: 1,
      label: 'Channel 1',
      refreshToken:
        settingsMap.get('youtube_refresh_token') ||
        process.env.YOUTUBE_REFRESH_TOKEN ||
        process.env.GOOGLE_REFRESH_TOKEN ||
        '',
      clientId: ch1ClientId,
      clientSecret: ch1ClientSecret,
      channelTitle: settingsMap.get('youtube_channel_1_title') || 'CBOT World',
      channelId: settingsMap.get('youtube_channel_1_id') || '',
    },
    {
      channelIndex: 2,
      label: 'Channel 2',
      refreshToken:
        settingsMap.get('youtube_refresh_token_2') ||
        process.env.YOUTUBE_REFRESH_TOKEN_2 ||
        process.env.GOOGLE_REFRESH_TOKEN_2 ||
        '',
      clientId:
        settingsMap.get('youtube_client_id_2') ||
        process.env.GOOGLE_CLIENT_ID_2 ||
        ch1ClientId,
      clientSecret:
        settingsMap.get('youtube_client_secret_2') ||
        process.env.GOOGLE_CLIENT_SECRET_2 ||
        ch1ClientSecret,
      channelTitle: settingsMap.get('youtube_channel_2_title') || 'Channel 2 (Backup)',
      channelId: settingsMap.get('youtube_channel_2_id') || '',
    },
    {
      channelIndex: 3,
      label: 'Channel 3',
      refreshToken:
        settingsMap.get('youtube_refresh_token_3') ||
        process.env.YOUTUBE_REFRESH_TOKEN_3 ||
        process.env.GOOGLE_REFRESH_TOKEN_3 ||
        '',
      clientId:
        settingsMap.get('youtube_client_id_3') ||
        process.env.GOOGLE_CLIENT_ID_3 ||
        ch1ClientId,
      clientSecret:
        settingsMap.get('youtube_client_secret_3') ||
        process.env.GOOGLE_CLIENT_SECRET_3 ||
        ch1ClientSecret,
      channelTitle: settingsMap.get('youtube_channel_3_title') || 'Channel 3 (Overflow)',
      channelId: settingsMap.get('youtube_channel_3_id') || '',
    },
  ];

  return specs.filter((s) => Boolean(s.refreshToken));
}

export async function getYouTubeChannelPool(): Promise<YouTubeChannelConfig[]> {
  const channels = await getAllConfiguredYouTubeChannels();
  if (channels.length === 0) return [];

  const setting = await prisma.systemSetting.findUnique({
    where: { key: 'youtube_active_channel_mode' },
  });
  const mode = setting?.value || 'AUTO_FAILOVER';

  if (mode === 'CHANNEL_1_ONLY') {
    const ch1 = channels.filter((c) => c.channelIndex === 1);
    return ch1.length > 0 ? ch1 : channels;
  }
  if (mode === 'CHANNEL_2_ONLY') {
    const ch2 = channels.filter((c) => c.channelIndex === 2);
    return ch2.length > 0 ? ch2 : channels;
  }
  if (mode === 'CHANNEL_3_ONLY') {
    const ch3 = channels.filter((c) => c.channelIndex === 3);
    return ch3.length > 0 ? ch3 : channels;
  }

  return channels;
}

const accessTokenCache = new Map<string, { token: string; expiresAt: number }>();

export async function getAccessTokenForChannel(channel: YouTubeChannelConfig): Promise<string> {
  const cacheKey = `${channel.channelIndex}:${channel.refreshToken.slice(-12)}`;
  const cached = accessTokenCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.token;
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: channel.clientId,
      client_secret: channel.clientSecret,
      refresh_token: channel.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    throw new Error(
      tokenData.error_description ||
        tokenData.error ||
        `Failed to refresh access token for YouTube ${channel.label}.`,
    );
  }
  const expiresInSec = Number(tokenData.expires_in) || 3600;
  accessTokenCache.set(cacheKey, {
    token: tokenData.access_token as string,
    expiresAt: Date.now() + Math.max(60, expiresInSec - 300) * 1000,
  });
  return tokenData.access_token as string;
}

function ytHeaders(accessToken: string) {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };
}

export type BroadcastDetails = {
  name: string;
  day: string;
  teamName?: string;
  opponentName?: string;
  teamTag?: string;
  opponentTag?: string;
  stage?: string;
  editionTitle?: string;
  timeRange?: string;
  endIso?: string;
};

function formatIst(date: Date) {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
  return `${formatted} IST`;
}

function shortIstTime(date: Date) {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(date)
    .replace(/\s/g, '')
    .toLowerCase();
  return `${time} IST`;
}

function firstFittingTitle(candidates: string[]) {
  const fit = candidates.find((value) => value.length > 0 && value.length <= 100);
  return (fit || candidates[candidates.length - 1] || 'CBOT Live').slice(0, 100);
}

function buildBroadcastCopy(details: BroadcastDetails, fallbackEditionTitle: string) {
  const name = details.name.trim();
  const day = details.day.trim();
  const teamName = details.teamName?.trim() || '';
  const opponentName = details.opponentName?.trim() || '';
  const teamTag = details.teamTag?.trim() || '';
  const opponentTag = details.opponentTag?.trim() || '';
  const stage = details.stage?.trim() || '';
  const editionTitle = details.editionTitle?.trim() || fallbackEditionTitle;
  const timeRange = details.timeRange?.trim() || '';
  const matchLine = teamName && opponentName ? `${teamName} vs ${opponentName}` : teamName || opponentName;
  const shortMatch =
    teamTag && opponentTag ? `${teamTag} vs ${opponentTag}` : matchLine;

  const startedAt = new Date();
  const startedStamp = formatIst(startedAt);
  const startedShort = shortIstTime(startedAt);
  const dayEnd = details.endIso ? new Date(details.endIso) : null;
  const dayEndValid = dayEnd && !Number.isNaN(dayEnd.getTime()) ? dayEnd : null;
  const beforeCutoff = dayEndValid ? startedAt.getTime() < dayEndValid.getTime() : null;

  const title = firstFittingTitle(
    [
      `${editionTitle} • ${name} • ${matchLine} • ${day} • ${startedShort}`,
      `${name} • ${matchLine} • ${day} • ${startedShort}`,
      `${name} • ${shortMatch} • ${day} • ${startedShort}`,
      `${name} • ${day} • ${startedShort}`,
    ].filter((value, index, all) => all.indexOf(value) === index),
  );

  const description = [
    editionTitle,
    '',
    `Player: ${name}`,
    matchLine ? `Match: ${matchLine}` : null,
    stage ? `Stage: ${stage}` : null,
    `Day: ${day}`,
    timeRange ? `Window: ${timeRange}` : null,
    '',
    `Started: ${startedStamp}`,
    dayEndValid ? `Day ends: ${formatIst(dayEndValid)}` : null,
    beforeCutoff === null ? null : `Before 8pm cutoff: ${beforeCutoff ? 'YES' : 'NO'}`,
  ]
    .filter((line) => line !== null)
    .join('\n');

  return { title, description, matchLine, beforeCutoff };
}

async function fetchYouTubeWithRetry(
  url: string,
  options: RequestInit,
  contextLabel: string,
  maxRetries = 2,
): Promise<any> {
  let lastErrorPayload: any = null;

  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    try {
      const res = await fetch(url, options);
      const data = await res.json().catch(() => ({}));

      if (res.ok && !data.error) {
        return data;
      }

      lastErrorPayload = data;
      const isQuotaOrLimit = isYouTubeQuotaOrLimitError(data);
      const reason = data?.error?.errors?.[0]?.reason || '';

      // Avoid hammering YouTube on daily quota errors; only retry transient rate/server errors with gentle backoff.
      const isDailyQuota = reason === 'quotaExceeded' || reason === 'dailyLimitExceeded';
      if (
        !isDailyQuota &&
        attempt < maxRetries - 1 &&
        (isQuotaOrLimit || res.status === 429 || res.status === 500 || res.status === 503)
      ) {
        const delayMs = 2500 * Math.pow(2, attempt) + Math.floor(Math.random() * 600);
        console.warn(
          `[YouTube Live] Rate limit / retryable error on ${contextLabel} (attempt ${attempt + 1}/${maxRetries}): reason=${reason}. Waiting ${delayMs}ms before retrying...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      return data;
    } catch (fetchErr: any) {
      if (attempt < maxRetries - 1) {
        const delayMs = 2000 * Math.pow(2, attempt);
        console.warn(`[YouTube Live] Network error on ${contextLabel} (attempt ${attempt + 1}/${maxRetries}). Retrying in ${delayMs}ms...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw fetchErr;
    }
  }

  return lastErrorPayload;
}

async function createLiveSessionOnChannel(
  channel: YouTubeChannelConfig,
  details: BroadcastDetails,
  broadcastCopy: { title: string; description: string },
): Promise<CreateBroadcastResult> {
  const accessToken = await getAccessTokenForChannel(channel);
  const { title, description } = broadcastCopy;
  const scheduledStartTime = new Date().toISOString();

  const broadcast = await fetchYouTubeWithRetry(
    'https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet,status,contentDetails',
    {
      method: 'POST',
      headers: ytHeaders(accessToken),
      body: JSON.stringify({
        snippet: { title, description, scheduledStartTime },
        status: {
          privacyStatus: 'public',
          selfDeclaredMadeForKids: false,
        },
        contentDetails: {
          enableAutoStart: true,
          enableAutoStop: true,
          enableDvr: true,
          recordFromStart: true,
        },
      }),
    },
    `liveBroadcasts.insert on ${channel.label}`,
  );
  if (!broadcast.id) youtubeError(broadcast, `Failed to create YouTube broadcast on ${channel.label}.`);

  const stream = await fetchYouTubeWithRetry(
    'https://www.googleapis.com/youtube/v3/liveStreams?part=snippet,cdn',
    {
      method: 'POST',
      headers: ytHeaders(accessToken),
      body: JSON.stringify({
        snippet: { title: `${title} stream` },
        cdn: {
          frameRate: '30fps',
          ingestionType: 'rtmp',
          resolution: '720p',
        },
      }),
    },
    `liveStreams.insert on ${channel.label}`,
  );
  if (!stream.id) youtubeError(stream, `Failed to create YouTube stream on ${channel.label}.`);

  const bound = await fetchYouTubeWithRetry(
    `https://www.googleapis.com/youtube/v3/liveBroadcasts/bind?id=${broadcast.id}&streamId=${stream.id}&part=id,snippet,contentDetails,status`,
    {
      method: 'POST',
      headers: ytHeaders(accessToken),
    },
    `liveBroadcasts.bind on ${channel.label}`,
  );
  if (bound.error) youtubeError(bound, `Failed to bind YouTube broadcast on ${channel.label}.`);

  const ingestionAddress = stream.cdn?.ingestionInfo?.ingestionAddress as string | undefined;
  const streamName = stream.cdn?.ingestionInfo?.streamName as string | undefined;
  if (!ingestionAddress || !streamName) {
    throw new Error(`YouTube did not return complete stream credentials on ${channel.label}.`);
  }

  const secureIngestion = ingestionAddress.replace(/^rtmp:\/\//i, 'rtmps://');

  return {
    broadcastId: broadcast.id,
    streamId: stream.id,
    ingestionAddress: secureIngestion,
    streamName,
    watchUrl: `https://www.youtube.com/watch?v=${broadcast.id}`,
    title,
    channelIndex: channel.channelIndex,
    channelTitle: channel.channelTitle,
  };
}

let lastCleanupRunAt = 0;
let activeCleanupPromise: Promise<number> | null = null;
const CLEANUP_THROTTLE_MS = 3 * 60 * 1000;

/**
 * Automatically discovers any broadcasts that are in 'ready' or 'created' status
 * with 0 seconds duration (older than minAgeMinutes, default 5m) and deletes them from YouTube.
 * Throttled so concurrent Go Live taps don't hammer the YouTube API.
 */
export async function cleanupOrphanedReadyBroadcasts(minAgeMinutes = 5, force = false): Promise<number> {
  if (activeCleanupPromise) return activeCleanupPromise;
  if (!force && Date.now() - lastCleanupRunAt < CLEANUP_THROTTLE_MS) {
    return 0;
  }

  lastCleanupRunAt = Date.now();
  activeCleanupPromise = (async () => {
    try {
      const pool = await getYouTubeChannelPool();
      if (pool.length === 0) return 0;

      let totalDeleted = 0;
      const cutoffTime = Date.now() - minAgeMinutes * 60 * 1000;

      for (const channel of pool) {
        try {
          const accessToken = await getAccessTokenForChannel(channel);
          const url = 'https://www.googleapis.com/youtube/v3/liveBroadcasts?part=id,snippet,status&broadcastStatus=upcoming&maxResults=50';
          const res = await fetch(url, { headers: ytHeaders(accessToken) });
          const data = await res.json();

          if (!data.items || !Array.isArray(data.items) || data.items.length === 0) {
            continue;
          }

          const candidates = data.items.filter((item: any) => {
            const status = item.status?.lifeCycleStatus;
            if (status !== 'ready' && status !== 'created') return false;
            const scheduledTime = new Date(
              item.snippet?.scheduledStartTime || item.snippet?.publishedAt || 0,
            ).getTime();
            return scheduledTime <= cutoffTime;
          });

          if (candidates.length === 0) continue;

          // Batch-check video durations in a single API call instead of N separate calls
          const ids = candidates.map((c: any) => c.id).filter(Boolean).slice(0, 50);
          const durationById = new Map<string, string>();
          if (ids.length > 0) {
            const vRes = await fetch(
              `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${encodeURIComponent(ids.join(','))}`,
              { headers: ytHeaders(accessToken) },
            );
            const vData = await vRes.json();
            for (const v of vData.items || []) {
              if (v.id) durationById.set(v.id, v.contentDetails?.duration || '');
            }
          }

          for (const item of candidates) {
            const duration = durationById.get(item.id);

            // P0D or PT0S or empty duration means 0s recorded
            if (!duration || duration === 'P0D' || duration === 'PT0S') {
              console.log(
                `[YouTube Live] Found orphaned ready broadcast with 0s duration: ${item.id} ("${item.snippet?.title}"). Deleting from YouTube...`,
              );
              const dRes = await fetch(
                `https://www.googleapis.com/youtube/v3/liveBroadcasts?id=${encodeURIComponent(item.id)}`,
                {
                  method: 'DELETE',
                  headers: ytHeaders(accessToken),
                },
              );

              if (dRes.status === 204 || dRes.status === 200 || dRes.status === 404) {
                totalDeleted += 1;
                try {
                  await prisma.liveStream.updateMany({
                    where: {
                      OR: [
                        { youtubeBroadcastId: item.id },
                        { youtubeVideoId: item.id },
                      ],
                      status: { in: ['READY', 'CREATED'] },
                    },
                    data: {
                      status: 'EXPIRED',
                      youtubeUrl: null,
                      youtubeEmbedUrl: null,
                    },
                  });
                } catch (dbErr) {
                  console.warn('[YouTube Live] DB update error during ghost cleanup:', dbErr);
                }
              }
            }
          }
        } catch (chErr) {
          console.warn(`[YouTube Live] cleanupOrphanedReadyBroadcasts warning on ${channel.label}:`, chErr);
        }
      }

      if (totalDeleted > 0) {
        console.log(`[YouTube Live] Automatically deleted ${totalDeleted} orphaned 0s broadcasts.`);
      }
      return totalDeleted;
    } catch (err) {
      console.warn('[YouTube Live] cleanupOrphanedReadyBroadcasts error:', err);
      return 0;
    } finally {
      activeCleanupPromise = null;
    }
  })();

  return activeCleanupPromise;
}

let broadcastQueueTail: Promise<unknown> = Promise.resolve();
let lastSessionCompletedAt = 0;
const MIN_SESSION_GAP_MS = 800;

function enqueueBroadcastCreation<T>(fn: () => Promise<T>): Promise<T> {
  const run = broadcastQueueTail.then(async () => {
    const elapsed = Date.now() - lastSessionCompletedAt;
    if (elapsed < MIN_SESSION_GAP_MS) {
      await new Promise((resolve) => setTimeout(resolve, MIN_SESSION_GAP_MS - elapsed));
    }
    try {
      return await fn();
    } finally {
      lastSessionCompletedAt = Date.now();
    }
  });
  broadcastQueueTail = run.catch(() => undefined);
  return run;
}

const DAILY_STATS_KEY = 'youtube_channel_daily_stats';

export type ChannelDayStat = {
  success: number;
  failed: number;
  errors: Record<string, number>;
};

export type DailyChannelStatsRow = {
  date: string;
  ch1: ChannelDayStat;
  ch2: ChannelDayStat;
  ch3: ChannelDayStat;
};

function istDateKey(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function emptyStat(): ChannelDayStat {
  return { success: 0, failed: 0, errors: {} };
}

function extractErrorReason(error: any): string {
  const reason = String(error?.reason || error?.error?.errors?.[0]?.reason || '').trim();
  if (reason) return reason;
  const msg = String(error?.message || error || 'unknownError').trim();
  if (msg.toLowerCase().includes('multiple players are going live')) return 'userRequestsExceedRateLimit';
  if (msg.toLowerCase().includes('daily api quota')) return 'quotaExceeded';
  if (msg.toLowerCase().includes('too many live streams')) return 'concurrentBroadcastsExceedLimit';
  if (msg.toLowerCase().includes('too many active or scheduled')) return 'userBroadcastsExceedLimit';
  return msg.slice(0, 60) || 'unknownError';
}

async function recordYouTubeChannelAttempt(opts: {
  channelIndex: number;
  success: boolean;
  error?: any;
}) {
  try {
    const today = istDateKey();
    const existing = await prisma.systemSetting.findUnique({ where: { key: DAILY_STATS_KEY } });
    let store: Record<string, Record<string, ChannelDayStat>> = {};
    if (existing?.value) {
      try {
        store = JSON.parse(existing.value) || {};
      } catch {
        store = {};
      }
    }

    const dayBucket = store[today] || {};
    const chKey = String(opts.channelIndex);
    const current = dayBucket[chKey] || emptyStat();
    if (!current.errors) current.errors = {};

    if (opts.success) {
      current.success = (current.success || 0) + 1;
    } else {
      current.failed = (current.failed || 0) + 1;
      const reason = extractErrorReason(opts.error);
      current.errors[reason] = (current.errors[reason] || 0) + 1;
    }

    dayBucket[chKey] = current;
    store[today] = dayBucket;

    // Keep last 30 days only
    const sortedDates = Object.keys(store).sort();
    if (sortedDates.length > 30) {
      for (const oldDate of sortedDates.slice(0, sortedDates.length - 30)) {
        delete store[oldDate];
      }
    }

    await prisma.systemSetting.upsert({
      where: { key: DAILY_STATS_KEY },
      update: { value: JSON.stringify(store) },
      create: { key: DAILY_STATS_KEY, value: JSON.stringify(store) },
    });
  } catch (err) {
    console.warn('[YouTube Live] Failed to record daily channel stats:', err);
  }
}

export async function getYouTubeChannelDailyStats(days = 14): Promise<DailyChannelStatsRow[]> {
  const safeDays = Math.min(30, Math.max(1, days));
  const setting = await prisma.systemSetting.findUnique({ where: { key: DAILY_STATS_KEY } });
  let store: Record<string, Record<string, ChannelDayStat>> = {};
  if (setting?.value) {
    try {
      store = JSON.parse(setting.value) || {};
    } catch {
      store = {};
    }
  }

  // Also backfill historical LiveStream counts on Channel 1 for dates not yet recorded in store
  const startDate = new Date(Date.now() - (safeDays - 1) * 24 * 60 * 60 * 1000);
  const historicalStreams = await prisma.liveStream.findMany({
    where: { createdAt: { gte: startDate } },
    select: { createdAt: true, status: true, failureReason: true },
  });
  const streamCountsByDate = new Map<string, ChannelDayStat>();
  for (const s of historicalStreams) {
    const dk = istDateKey(s.createdAt);
    const cur = streamCountsByDate.get(dk) || emptyStat();
    if (s.status === 'FAILED') {
      cur.failed += 1;
      const reason = s.failureReason ? s.failureReason.slice(0, 50) : 'streamFailed';
      cur.errors[reason] = (cur.errors[reason] || 0) + 1;
    } else {
      cur.success += 1;
    }
    streamCountsByDate.set(dk, cur);
  }

  const rows: DailyChannelStatsRow[] = [];
  for (let i = safeDays - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
    const dk = istDateKey(d);
    const dayStore = store[dk];
    const normalize = (s?: ChannelDayStat): ChannelDayStat => ({
      success: s?.success || 0,
      failed: s?.failed || 0,
      errors: s?.errors || {},
    });

    const ch1 = dayStore?.['1']
      ? normalize(dayStore['1'])
      : normalize(streamCountsByDate.get(dk));
    const ch2 = normalize(dayStore?.['2']);
    const ch3 = normalize(dayStore?.['3']);

    rows.push({ date: dk, ch1, ch2, ch3 });
  }

  return rows;
}

/**
 * Creates a YouTube live broadcast session with paced queueing and silent failover across connected channels.
 */
export async function createLiveSession(details: BroadcastDetails): Promise<CreateBroadcastResult> {
  return enqueueBroadcastCreation(async () => {
    const channelPool = await getYouTubeChannelPool();
    if (channelPool.length === 0) {
      throw new Error(
        'YouTube is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_REFRESH_TOKEN (or authorize the channel in organizer admin).',
      );
    }

    // Throttled background cleanup of abandoned ready broadcasts older than 5m (at most once per 3m)
    void cleanupOrphanedReadyBroadcasts(5).catch(() => {});

  const site = await getWebsiteCmsSite();
  const broadcastCopy = buildBroadcastCopy(details, `${site.shortName} ${site.editionLabel}`);

  let lastError: any = null;

  for (let i = 0; i < channelPool.length; i += 1) {
    const channel = channelPool[i];
    try {
      const session = await createLiveSessionOnChannel(channel, details, broadcastCopy);
      await recordYouTubeChannelAttempt({ channelIndex: channel.channelIndex, success: true });
      if (i > 0) {
        console.log(`[YouTube Live] Successfully failed over to ${channel.label} (${channel.channelTitle}).`);
      }
      return session;
    } catch (error: any) {
      lastError = error;
      await recordYouTubeChannelAttempt({ channelIndex: channel.channelIndex, success: false, error });
      const isQuotaOrLimit = isYouTubeQuotaOrLimitError(error);
      console.warn(
        `[YouTube Live] Attempt on ${channel.label} (${channel.channelTitle}) failed:`,
        error?.message || error,
        `(Quota/Limit: ${isQuotaOrLimit})`,
      );

      // If we hit a rate/broadcast limit, run an emergency sweep of any 0s ghost broadcasts and retry once
      if (isQuotaOrLimit) {
        try {
          const cleaned = await cleanupOrphanedReadyBroadcasts(1, true);
          if (cleaned > 0) {
            console.log(`[YouTube Live] Emergency cleanup deleted ${cleaned} ghost broadcasts. Retrying session creation...`);
            const session = await createLiveSessionOnChannel(channel, details, broadcastCopy);
            await recordYouTubeChannelAttempt({ channelIndex: channel.channelIndex, success: true });
            return session;
          }
        } catch (emergencyErr) {
          await recordYouTubeChannelAttempt({ channelIndex: channel.channelIndex, success: false, error: emergencyErr });
          console.warn('[YouTube Live] Emergency ghost cleanup retry attempt failed:', emergencyErr);
        }
      }

      // If there's another channel in the pool and this was a quota/limit or channel-level failure, try next channel seamlessly
      if (i < channelPool.length - 1 && isQuotaOrLimit) {
        const nextChannel = channelPool[i + 1];
        console.warn(
          `[YouTube Live] Silently failing over from ${channel.label} to ${nextChannel.label} (${nextChannel.channelTitle})...`,
        );
        continue;
      }

      // If no more channels or non-recoverable, break
      break;
    }
  }

  throw lastError || new Error('Failed to create YouTube broadcast session across available channels.');
  });
}

export type ChannelVideoItem = {
  youtubeVideoId: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string | null;
  youtubeUrl: string;
  channelIndex?: number;
  channelTitle?: string;
};

export async function getAccessToken(): Promise<string> {
  const pool = await getYouTubeChannelPool();
  if (pool.length === 0) {
    throw new Error('No YouTube channel configured.');
  }
  return getAccessTokenForChannel(pool[0]);
}

/** Official CBOTWORLD channel uploads aggregated across all connected YouTube channels in the pool. */
export async function listOfficialChannelVideos(limit = 300): Promise<ChannelVideoItem[]> {
  try {
    const pool = await getAllConfiguredYouTubeChannels();
    if (pool.length === 0) return [];

    const allItems: ChannelVideoItem[] = [];
    const seenIds = new Set<string>();

    for (const channel of pool) {
      try {
        const accessToken = await getAccessTokenForChannel(channel);
        const chRes = await fetch(
          'https://www.googleapis.com/youtube/v3/channels?part=contentDetails,snippet&mine=true',
          { headers: ytHeaders(accessToken) },
        );
        const chData = await chRes.json();
        const uploads = chData.items?.[0]?.contentDetails?.relatedPlaylists?.uploads as string | undefined;
        if (!uploads) continue;

        let pageToken = '';
        let countForChannel = 0;
        const maxPerChannel = Math.ceil(limit / Math.max(1, pool.length)) + 50;

        while (countForChannel < maxPerChannel) {
          const url = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
          url.searchParams.set('part', 'snippet,contentDetails');
          url.searchParams.set('playlistId', uploads);
          url.searchParams.set('maxResults', '50');
          if (pageToken) url.searchParams.set('pageToken', pageToken);

          const res = await fetch(url.toString(), { headers: ytHeaders(accessToken) });
          const data = await res.json();
          if (data.error) {
            console.warn(`[YouTube Live] Error fetching uploads for ${channel.label}:`, data.error?.message || data.error);
            break;
          }

          for (const it of data.items || []) {
            const id = it.contentDetails?.videoId || it.snippet?.resourceId?.videoId;
            if (!id || seenIds.has(id)) continue;
            seenIds.add(id);
            allItems.push({
              youtubeVideoId: id,
              title: it.snippet?.title || 'CBOT WORLD',
              publishedAt: it.contentDetails?.videoPublishedAt || it.snippet?.publishedAt || '',
              thumbnailUrl:
                it.snippet?.thumbnails?.high?.url || it.snippet?.thumbnails?.medium?.url || null,
              youtubeUrl: `https://www.youtube.com/watch?v=${id}`,
              channelIndex: channel.channelIndex,
              channelTitle: channel.channelTitle,
            });
            countForChannel += 1;
          }

          pageToken = data.nextPageToken || '';
          if (!pageToken) break;
        }
      } catch (channelErr) {
        console.warn(`[YouTube Live] listOfficialChannelVideos skipped ${channel.label}:`, channelErr);
      }
    }

    // Sort aggregated videos newest first
    allItems.sort((a, b) => {
      const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
      const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
      return tb - ta;
    });

    return allItems.slice(0, limit);
  } catch (error) {
    console.error('listOfficialChannelVideos:', error);
    return [];
  }
}

export async function transitionBroadcast(broadcastId: string, status: 'live' | 'complete') {
  const pool = await getYouTubeChannelPool();
  if (pool.length === 0) return;

  for (const channel of pool) {
    try {
      const accessToken = await getAccessTokenForChannel(channel);

      if (status === 'complete') {
        try {
          const res = await fetch(
            `https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?broadcastStatus=complete&id=${encodeURIComponent(broadcastId)}&part=id,status`,
            {
              method: 'POST',
              headers: ytHeaders(accessToken),
            },
          );
          const data = await res.json();
          if (!data.error || String(data.error.message || '').toLowerCase().includes('redundant')) {
            return; // Successfully completed on this channel
          }

          // If the broadcast was never live (e.g. user backed out while it was ready/created),
          // transition to complete fails with "Invalid transition". Delete the orphaned broadcast so it doesn't linger!
          const errMsg = String(data.error?.message || '').toLowerCase();
          const reason = String(data.error?.errors?.[0]?.reason || '').toLowerCase();
          if (errMsg.includes('invalid transition') || errMsg.includes('cannot transition') || reason.includes('invalid')) {
            console.log(`[YouTube Live] Broadcast ${broadcastId} cannot transition to complete (likely never streamed). Deleting ghost broadcast...`);
            await fetch(`https://www.googleapis.com/youtube/v3/liveBroadcasts?id=${encodeURIComponent(broadcastId)}`, {
              method: 'DELETE',
              headers: ytHeaders(accessToken),
            });
            return;
          }

          if (data.error?.code === 404) {
            // Not on this channel, try next channel in pool
            continue;
          }
          console.warn(`YouTube complete transition on ${channel.label} warning:`, data.error);
        } catch (err) {
          console.warn(`YouTube complete transition on ${channel.label} error:`, err);
        }
        continue;
      }

      // status === 'live'
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          const res = await fetch(
            `https://www.googleapis.com/youtube/v3/liveBroadcasts/transition?broadcastStatus=live&id=${encodeURIComponent(broadcastId)}&part=id,status`,
            {
              method: 'POST',
              headers: ytHeaders(accessToken),
            },
          );
          const data = await res.json();
          if (!data.error) return;

          const errMsg = String(data.error?.message || '').toLowerCase();
          const reason = String(data.error?.errors?.[0]?.reason || '').toLowerCase();
          if (errMsg.includes('redundant') || errMsg.includes('already') || reason.includes('redundant')) {
            return;
          }

          if (data.error?.code === 404) {
            // Broadcast not on this channel
            break;
          }

          if (attempt >= 1) {
            const checkRes = await fetch(
              `https://www.googleapis.com/youtube/v3/liveBroadcasts?id=${encodeURIComponent(broadcastId)}&part=status`,
              { headers: ytHeaders(accessToken) },
            );
            const checkData = await checkRes.json();
            const lifeCycle = checkData.items?.[0]?.status?.lifeCycleStatus;
            if (lifeCycle === 'live' || lifeCycle === 'liveStarting' || lifeCycle === 'testing' || lifeCycle === 'ready') {
              return;
            }
          }
        } catch (err) {
          console.warn(`YouTube live transition attempt ${attempt + 1} on ${channel.label} warning:`, err);
        }

        if (attempt === maxAttempts - 1) {
          console.log(`YouTube transition on ${channel.label} auto-start stream active.`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (channelErr) {
      console.warn(`[YouTube Live] transitionBroadcast error on ${channel.label}:`, channelErr);
    }
  }
}
