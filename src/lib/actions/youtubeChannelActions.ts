'use server';

import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { unstable_noStore as noStore } from 'next/cache';
import {
  getAllConfiguredYouTubeChannels,
  getAccessTokenForChannel,
  getYouTubeChannelDailyStats,
} from '@/lib/youtube-live';

async function verifyAdminAuth() {
  const session = await getServerSession(authOptions);
  if (!session || !session.user) {
    throw new Error('Unauthorized');
  }
  const role = (session.user as any).role;
  if (role !== 'ORGANIZER' && role !== 'SUPER_ADMIN') {
    throw new Error('Forbidden: Admin access required');
  }
  return session;
}

export async function getYouTubeChannelsStatusAction() {
  noStore();
  try {
    await verifyAdminAuth();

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
            'youtube_active_channel_mode',
          ],
        },
      },
    });
    const map = new Map(settings.map((s) => [s.key, s.value]));

    const buildChannelStatus = (idx: 1 | 2 | 3, fallbackTitle: string) => {
      const tokenKey = idx === 1 ? 'youtube_refresh_token' : `youtube_refresh_token_${idx}`;
      const dbToken = map.get(tokenKey);
      const envToken =
        idx === 1
          ? process.env.YOUTUBE_REFRESH_TOKEN || process.env.GOOGLE_REFRESH_TOKEN
          : idx === 2
            ? process.env.YOUTUBE_REFRESH_TOKEN_2 || process.env.GOOGLE_REFRESH_TOKEN_2
            : process.env.YOUTUBE_REFRESH_TOKEN_3 || process.env.GOOGLE_REFRESH_TOKEN_3;
      const connected = Boolean(dbToken || envToken);
      const title = map.get(`youtube_channel_${idx}_title`) || (connected ? fallbackTitle : 'Not Connected');
      const channelId = map.get(`youtube_channel_${idx}_id`) || '';
      const customClientId = map.get(`youtube_client_id_${idx}`) || '';
      const hasCustomSecret = Boolean(map.get(`youtube_client_secret_${idx}`));
      const envClientId =
        idx === 1
          ? process.env.GOOGLE_CLIENT_ID
          : idx === 2
            ? process.env.GOOGLE_CLIENT_ID_2 || process.env.GOOGLE_CLIENT_ID
            : process.env.GOOGLE_CLIENT_ID_3 || process.env.GOOGLE_CLIENT_ID;
      const envClientSecret =
        idx === 1
          ? process.env.GOOGLE_CLIENT_SECRET
          : idx === 2
            ? process.env.GOOGLE_CLIENT_SECRET_2 || process.env.GOOGLE_CLIENT_SECRET
            : process.env.GOOGLE_CLIENT_SECRET_3 || process.env.GOOGLE_CLIENT_SECRET;

      return {
        connected,
        title,
        channelId,
        source: dbToken ? 'DATABASE' : envToken ? 'ENV' : 'NONE',
        hasClientId: Boolean(customClientId || envClientId),
        hasClientSecret: Boolean(hasCustomSecret || envClientSecret),
        customClientId,
      };
    };

    const mode = (map.get('youtube_active_channel_mode') as any) || 'AUTO_FAILOVER';

    return {
      success: true,
      mode,
      channel1: buildChannelStatus(1, 'Channel 1 (Primary)'),
      channel2: buildChannelStatus(2, 'Channel 2 (Backup)'),
      channel3: buildChannelStatus(3, 'Channel 3 (Overflow)'),
    };
  } catch (err: any) {
    const empty = { connected: false, title: '', channelId: '', source: 'NONE', hasClientId: false, hasClientSecret: false, customClientId: '' };
    return {
      success: false,
      error: err?.message || 'Failed to fetch YouTube channel statuses',
      mode: 'AUTO_FAILOVER',
      channel1: empty,
      channel2: empty,
      channel3: empty,
    };
  }
}

export async function testYouTubeChannelConnectionAction(channelIndex: 1 | 2 | 3) {
  noStore();
  try {
    await verifyAdminAuth();

    const pool = await getAllConfiguredYouTubeChannels();
    const config = pool.find((c) => c.channelIndex === channelIndex);

    if (!config || !config.refreshToken) {
      return {
        success: false,
        error: `Channel ${channelIndex} is not connected. Please click 'Connect Google OAuth' first.`,
      };
    }

    const accessToken = await getAccessTokenForChannel(config);

    const profileRes = await fetch(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails,statistics&mine=true',
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );

    const data = await profileRes.json();
    if (data.error) {
      return {
        success: false,
        error: data.error?.message || `YouTube API Error ${data.error?.code}`,
      };
    }

    const item = data.items?.[0];
    if (!item) {
      return {
        success: false,
        error: 'No YouTube channel found for the authenticated Google account.',
      };
    }

    const channelTitle = item.snippet?.title || `Channel ${channelIndex}`;
    const channelId = item.id || '';
    const subscriberCount = item.statistics?.subscriberCount || '0';
    const videoCount = item.statistics?.videoCount || '0';

    // Update title and ID in database
    const titleKey = `youtube_channel_${channelIndex}_title`;
    const idKey = `youtube_channel_${channelIndex}_id`;

    if (channelTitle) {
      await prisma.systemSetting.upsert({
        where: { key: titleKey },
        update: { value: channelTitle },
        create: { key: titleKey, value: channelTitle },
      });
    }

    if (channelId) {
      await prisma.systemSetting.upsert({
        where: { key: idKey },
        update: { value: channelId },
        create: { key: idKey, value: channelId },
      });
    }

    return {
      success: true,
      channelTitle,
      channelId,
      subscriberCount,
      videoCount,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to test connection',
    };
  }
}

export async function setYouTubeActiveModeAction(
  mode: 'AUTO_FAILOVER' | 'CHANNEL_1_ONLY' | 'CHANNEL_2_ONLY' | 'CHANNEL_3_ONLY',
) {
  noStore();
  try {
    await verifyAdminAuth();
    await prisma.systemSetting.upsert({
      where: { key: 'youtube_active_channel_mode' },
      update: { value: mode },
      create: { key: 'youtube_active_channel_mode', value: mode },
    });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to set active mode' };
  }
}

export async function saveYouTubeChannelOAuthAction(
  channelIndex: 1 | 2 | 3,
  clientId: string,
  clientSecret: string,
) {
  noStore();
  try {
    await verifyAdminAuth();
    const cleanId = clientId.trim();
    const cleanSecret = clientSecret.trim();
    const idKey = `youtube_client_id_${channelIndex}`;
    const secretKey = `youtube_client_secret_${channelIndex}`;

    if (!cleanId && !cleanSecret) {
      await prisma.systemSetting.deleteMany({ where: { key: { in: [idKey, secretKey] } } });
      return { success: true };
    }

    if (cleanId) {
      await prisma.systemSetting.upsert({
        where: { key: idKey },
        update: { value: cleanId },
        create: { key: idKey, value: cleanId },
      });
    }
    if (cleanSecret) {
      await prisma.systemSetting.upsert({
        where: { key: secretKey },
        update: { value: cleanSecret },
        create: { key: secretKey, value: cleanSecret },
      });
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save OAuth credentials' };
  }
}

export async function disconnectYouTubeChannelAction(channelIndex: 1 | 2 | 3) {
  noStore();
  try {
    await verifyAdminAuth();
    const tokenKey = channelIndex === 1 ? 'youtube_refresh_token' : `youtube_refresh_token_${channelIndex}`;
    const titleKey = `youtube_channel_${channelIndex}_title`;
    const idKey = `youtube_channel_${channelIndex}_id`;

    await prisma.systemSetting.deleteMany({
      where: { key: { in: [tokenKey, titleKey, idKey] } },
    });

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to disconnect channel' };
  }
}

export async function getYouTubeChannelDailyStatsAction(days = 14) {
  noStore();
  try {
    await verifyAdminAuth();
    const rows = await getYouTubeChannelDailyStats(days);
    return { success: true, rows };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to load daily channel stats', rows: [] };
  }
}
