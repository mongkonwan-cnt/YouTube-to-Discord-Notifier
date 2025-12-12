import "dotenv/config";
import axios from "axios";
import cron from "node-cron";
import fs from "node:fs";

const {
  YOUTUBE_API_KEY,
  YOUTUBE_CHANNEL_ID,
  DISCORD_WEBHOOK_URL,
  CRON = "*/5 * * * *",
} = process.env;

if (!YOUTUBE_API_KEY || !YOUTUBE_CHANNEL_ID || !DISCORD_WEBHOOK_URL) {
  console.error("Missing env: YOUTUBE_API_KEY, YOUTUBE_CHANNEL_ID, DISCORD_WEBHOOK_URL");
  process.exit(1);
}

const STATE_FILE = "./state.json";

type State = { lastVideoId: string | null };

function readState(): State {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as State;
  } catch {
    return { lastVideoId: null };
  }
}

function writeState(state: State) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/** YouTube API types */
type ChannelsListResponse = {
  items?: Array<{
    contentDetails?: {
      relatedPlaylists?: {
        uploads?: string;
      };
    };
  }>;
};

type PlaylistItemsListResponse = {
  items?: Array<{
    snippet?: {
      title?: string;
      publishedAt?: string;
      thumbnails?: {
        maxres?: { url: string };
        high?: { url: string };
        default?: { url: string };
      };
      resourceId?: {
        videoId?: string;
      };
    };
  }>;
};

async function getUploadsPlaylistId(channelId: string): Promise<string> {
  const url = "https://www.googleapis.com/youtube/v3/channels";

  const { data } = await axios.get<ChannelsListResponse>(url, {
    params: {
      part: "contentDetails",
      id: channelId,
      key: YOUTUBE_API_KEY,
    },
    timeout: 15000,
  });

  const uploads = data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) throw new Error("Could not find uploads playlist for this channelId.");
  return uploads;
}

type LatestUpload = {
  videoId: string;
  title: string;
  publishedAt: string;
  thumb?: string;
};

async function getLatestUpload(uploadsPlaylistId: string): Promise<LatestUpload | null> {
  const url = "https://www.googleapis.com/youtube/v3/playlistItems";

  const { data } = await axios.get<PlaylistItemsListResponse>(url, {
    params: {
      part: "snippet",
      playlistId: uploadsPlaylistId,
      maxResults: 1,
      key: YOUTUBE_API_KEY,
    },
    timeout: 15000,
  });

  const snippet = data.items?.[0]?.snippet;
  const videoId = snippet?.resourceId?.videoId;
  if (!videoId) return null;

  const title = snippet?.title ?? "New YouTube Upload";
  const publishedAt = snippet?.publishedAt ?? new Date().toISOString();
  const thumb =
    snippet?.thumbnails?.maxres?.url ||
    snippet?.thumbnails?.high?.url ||
    snippet?.thumbnails?.default?.url;

  return { videoId, title, publishedAt, thumb };
}

async function postToDiscord(upload: LatestUpload): Promise<void> {
  const videoUrl = `https://www.youtube.com/watch?v=${upload.videoId}`;

  const payload = {
    content: null,
    embeds: [
      {
        title: upload.title,
        url: videoUrl,
        description: "New upload on YouTube",
        timestamp: upload.publishedAt,
        thumbnail: upload.thumb ? { url: upload.thumb } : undefined,
      },
    ],
  };

  await axios.post(DISCORD_WEBHOOK_URL!, payload, {
    headers: { "Content-Type": "application/json" },
    timeout: 15000,
  });
}

async function checkOnce(): Promise<void> {
  const state = readState();

  const uploadsPlaylistId = await getUploadsPlaylistId(YOUTUBE_CHANNEL_ID!);
  const latest = await getLatestUpload(uploadsPlaylistId);
  if (!latest) return;

  if (state.lastVideoId === latest.videoId) {
    console.log(`[OK] No new video. last=${state.lastVideoId}`);
    return;
  }

  // กันสแปมตอนรันครั้งแรก: บันทึก lastVideoId เฉย ๆ ไม่โพสต์
  if (!state.lastVideoId) {
    console.log(`[INIT] Setting lastVideoId=${latest.videoId} (no post)`);
    writeState({ lastVideoId: latest.videoId });
    return;
  }

  console.log(`[NEW] ${latest.title} (${latest.videoId}) -> posting to Discord`);
  await postToDiscord(latest);
  writeState({ lastVideoId: latest.videoId });
}

console.log(`Scheduler started: ${CRON}`);

cron.schedule(CRON, () => {
  checkOnce().catch((e) => console.error("[ERROR]", e?.message ?? e));
});

// รันทันทีตอนเริ่ม
checkOnce().catch((e) => console.error("[ERROR]", e?.message ?? e));
