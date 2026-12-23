import { ExtractorEnv, defaultEnv } from './shared/env.js';
import { buildVideoInfo, backfillSizes, envFetch, selectFormat } from './shared/fetch.js';
import { classifyThrown, loginRequired, noVideo } from './shared/errors.js';
import { normalizeArtist, normalizeTitle } from './shared/social.js';
import { ExtractorOptions, Format, VideoInfo } from './shared/types.js';

interface TumblrMedia {
  url?: string;
  type?: string;
  width?: number;
  height?: number;
}

interface TumblrBlock {
  type?: string;
  text?: string;
  provider?: string;
  duration?: number;
  url?: string;
  media?: TumblrMedia | TumblrMedia[];
  poster?: TumblrMedia | TumblrMedia[];
}

interface TumblrPost {
  objectType?: string;
  idString?: string;
  id?: string;
  blogName?: string;
  summary?: string;
  content?: TumblrBlock[];
  trail?: { content?: TumblrBlock[] }[];
  blog?: { name?: string };
}

interface TumblrState {
  PeeprRoute?: {
    initialTimeline?: { objects?: TumblrPost[] };
  };
}

const POST_PATH = /^https?:\/\/(?:www\.)?tumblr\.com\/([^/?#]+)\/(\d{15,})(?:[/?#]|$)/iu;
const POST_SUBDOMAIN = /^https?:\/\/([^./?#]+)\.tumblr\.com\/post\/(\d{15,})(?:[/?#]|$)/iu;

function parsePostUrl(url: string): { blog: string; id: string } | null {
  const path = url.match(POST_PATH) ?? url.match(POST_SUBDOMAIN);
  return path ? { blog: path[1], id: path[2] } : null;
}

// reblogged posts keep the media in the trail, not the root content
function postBlocks(post: TumblrPost): TumblrBlock[] {
  const trail = (post.trail ?? []).flatMap((entry) => entry.content ?? []);
  return [...(post.content ?? []), ...trail];
}

// legacy blocks report source dims but serve a 720p copy; url size token is the
// real short side (…_720.mp4, …/s720/…)
const SIZE_TOKEN = /(?:_|\/s)(\d{3,4})(?=\.(?:mp4|mov)(?:[?#]|$)|\/)/iu;

function servedDims(source: TumblrMedia | undefined, mediaUrl: string) {
  const token = mediaUrl.match(SIZE_TOKEN)?.[1];
  const width = source?.width;
  const height = source?.height;
  if (!token || !width || !height) return { width, height };
  const scale = Number(token) / Math.min(width, height);
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

function videoBlocks(post: TumblrPost): TumblrBlock[] {
  return postBlocks(post).filter(
    (block) =>
      block.type === 'video' &&
      (!block.provider || block.provider === 'tumblr')
  );
}

function videoFormats(post: TumblrPost): Format[] {
  return videoBlocks(post)
    .flatMap((block, index) => {
      const mediaItems = [block.media, block.poster].flatMap((items) =>
        Array.isArray(items) ? items : items ? [items] : []
      );
      const source = mediaItems.find((item) => item.type?.startsWith('video/'));
      const mediaUrl = source?.url ?? block.url;
      if (!mediaUrl) return [];
      const { width, height } = servedDims(source, mediaUrl);
      const shortSide = width && height ? Math.min(width, height) : height;
      return [{
        formatId: `video-${index + 1}`,
        url: mediaUrl,
        extension: mediaUrl.toLowerCase().includes('.mov') ? 'mov' : 'mp4',
        width,
        height,
        resolution: width && height ? `${width}x${height}` : undefined,
        quality: shortSide ? `${shortSide}p` : 'Tumblr video',
        vcodec: 'h264',
        isVideo: true,
        isAudio: false,
        isMuxed: true,
      }];
    });
}

export function createTumblrExtractor(env: ExtractorEnv = defaultEnv) {
  async function getInfo(url: string, _options: ExtractorOptions = {}): Promise<VideoInfo | null> {
    const parsed = parsePostUrl(url);
    if (!parsed) return null;
    try {
      const response = await envFetch(env, url);
      if (/\/login_required/iu.test(response.url)) throw loginRequired('Tumblr');
      if (!response.ok) throw noVideo('Tumblr');
      const html = await response.text();
      const stateMatch = html.match(/<script[^>]+id=["']___INITIAL_STATE___["'][^>]*>([\s\S]*?)<\/script>/iu);
      if (!stateMatch) throw noVideo('Tumblr');
      const state = JSON.parse(stateMatch[1]) as TumblrState;
      const post = state.PeeprRoute?.initialTimeline?.objects?.find(
        (entry) => entry.objectType === 'post' && (entry.idString ?? entry.id) === parsed.id
      );
      if (!post) throw noVideo('Tumblr');
      const blocks = videoBlocks(post);
      const formats = videoFormats(post);
      if (formats.length === 0) throw noVideo('Tumblr');
      await backfillSizes(env, formats);
      const info = buildVideoInfo({
        id: post.idString ?? post.id ?? parsed.id,
        title: post.summary || 'Tumblr Video',
        uploader: post.blog?.name || post.blogName || parsed.blog,
        duration: blocks[0]?.duration,
        thumbnail: (() => {
          const poster = blocks[0]?.poster;
          return Array.isArray(poster) ? poster[0]?.url : poster?.url;
        })(),
        webpageUrl: url,
        formats,
        extractorKey: 'tumblr',
      });
      info.title = normalizeTitle(info as unknown as Record<string, unknown>);
      info.uploader = normalizeArtist(info as unknown as Record<string, unknown>);
      return info;
    } catch (error: unknown) {
      throw classifyThrown(error, 'Tumblr');
    }
  }

  function getStream(videoInfo: VideoInfo, options: ExtractorOptions = {}): Promise<ReadableStream> {
    const selected = selectFormat(videoInfo, options);
    if (!selected?.url) throw noVideo('Tumblr');
    return env.streamUrl(selected.url, {});
  }

  return { getInfo, getStream };
}
