import { describe, expect, it, vi } from 'vitest';
import { createTumblrExtractor } from '../src/tumblr.js';
import type { ExtractorEnv } from '../src/shared/env.js';

const post = {
  idString: '123456789012345678',
  blogName: 'testblog',
  summary: 'Test video post',
  blog: { name: 'testblog' },
  content: [
    {
      type: 'video',
      url: 'https://va.media.tumblr.com/post.mp4',
      media: {
        mediaKey: 'post-key',
        type: 'video/mp4',
        width: 1280,
        height: 720,
        url: 'https://va.media.tumblr.com/post.mp4',
      },
      poster: [
        {
          type: 'image/jpeg',
          url: 'https://va.media.tumblr.com/post-poster.jpg',
        },
      ],
    },
  ],
};

function html(body: unknown): Response {
  return new Response(
    `<script type="application/json" id="___INITIAL_STATE___">${JSON.stringify(body)}</script>`,
    { status: 200 }
  );
}

const envWith = (response: unknown): ExtractorEnv => ({
  fetch: vi.fn().mockResolvedValue(response) as unknown as typeof globalThis.fetch,
  streamUrl: vi.fn(async () => new ReadableStream()) as unknown as ExtractorEnv['streamUrl'],
});

const videoState = (content: unknown[] = post.content) =>
  html({
    PeeprRoute: {
      initialTimeline: { objects: [{ ...post, objectType: 'post', content }] },
    },
  });

describe('Tumblr extractor', () => {
  it('extracts public video post data from page state', async () => {
    const info = await createTumblrExtractor(envWith(videoState())).getInfo(
      'https://www.tumblr.com/testblog/123456789012345678/test-video'
    );

    expect(info?.extractorKey).toBe('tumblr');
    expect(info?.title).toBe('Test video post');
    expect(info?.uploader).toBe('testblog');
    expect(info?.formats[0]).toMatchObject({
      url: 'https://va.media.tumblr.com/post.mp4',
      extension: 'mp4',
      width: 1280,
      height: 720,
      isMuxed: true,
    });
  });

  it('parses legacy subdomain post urls', async () => {
    const info = await createTumblrExtractor(envWith(videoState())).getInfo(
      'https://testblog.tumblr.com/post/123456789012345678/test-video'
    );
    expect(info?.formats[0]?.url).toBe('https://va.media.tumblr.com/post.mp4');
  });

  it('flags login-gated posts instead of no-video', async () => {
    await expect(
      createTumblrExtractor(
        envWith({
          ok: true,
          url: 'https://www.tumblr.com/login_required/testblog',
          text: async () => '',
        })
      ).getInfo('https://www.tumblr.com/testblog/123456789012345678')
    ).rejects.toThrow(/needs a login/iu);
  });

  it('trusts the url size token over legacy source dims', async () => {
    const legacy = {
      idString: '123456789012345678',
      blogName: 'testblog',
      summary: 'Legacy 1080 upload',
      blog: { name: 'testblog' },
      content: [
        {
          type: 'video',
          media: {
            type: 'video/mp4',
            width: 1920,
            height: 1080,
            url: 'https://va.media.tumblr.com/tumblr_abc_720.mp4',
          },
        },
      ],
    };

    const info = await createTumblrExtractor(
      envWith(
        html({
          PeeprRoute: {
            initialTimeline: { objects: [{ ...legacy, objectType: 'post' }] },
          },
        })
      )
    ).getInfo('https://www.tumblr.com/testblog/123456789012345678');

    expect(info?.formats[0]).toMatchObject({
      width: 1280,
      height: 720,
      quality: '720p',
      resolution: '1280x720',
    });
  });

  it('reports duration and probed file size', async () => {
    const body = `<script type="application/json" id="___INITIAL_STATE___">${JSON.stringify({
      PeeprRoute: {
        initialTimeline: {
          objects: [
            {
              ...post,
              objectType: 'post',
              content: [{ ...post.content[0], duration: 12 }],
            },
          ],
        },
      },
    })}</script>`;
    const env: ExtractorEnv = {
      fetch: vi.fn().mockResolvedValue(
        new Response(body, { status: 200, headers: { 'content-length': '1234' } })
      ) as unknown as typeof globalThis.fetch,
      streamUrl: vi.fn(async () => new ReadableStream()) as unknown as ExtractorEnv['streamUrl'],
    };

    const info = await createTumblrExtractor(env).getInfo(
      'https://www.tumblr.com/testblog/123456789012345678'
    );

    expect(info?.duration).toBe(12);
    expect(info?.formats[0]?.filesize).toBe(1234);
  });

  it('finds video reblogged into the trail', async () => {
    const info = await createTumblrExtractor(
      envWith(
        html({
          PeeprRoute: {
            initialTimeline: {
              objects: [
                {
                  ...post,
                  objectType: 'post',
                  content: [{ type: 'text', text: 'nice ride' }],
                  trail: [{ content: post.content }],
                },
              ],
            },
          },
        })
      )
    ).getInfo('https://www.tumblr.com/testblog/123456789012345678');

    expect(info?.formats[0]?.url).toBe('https://va.media.tumblr.com/post.mp4');
    expect(info?.thumbnail).toBe('https://va.media.tumblr.com/post-poster.jpg');
  });

  it('ignores embedded youtube/vimeo players', async () => {
    await expect(
      createTumblrExtractor(
        envWith(
          videoState([
            {
              type: 'video',
              provider: 'youtube',
              url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
              media: {
                type: 'video/mp4',
                url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
              },
            },
          ])
        )
      ).getInfo('https://www.tumblr.com/testblog/123456789012345678')
    ).rejects.toThrow(/downloadable video/iu);
  });

  it('rejects image-only posts', async () => {
    await expect(
      createTumblrExtractor(
        envWith(videoState([{ type: 'image' }]))
      ).getInfo('https://www.tumblr.com/testblog/123456789012345678')
    ).rejects.toThrow(/downloadable video/iu);
  });
});
