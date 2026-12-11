/* AuraMemo 前端壳缓存：让电脑网页端的 CSS / JS / WebP / Three.js 命中本地缓存，
   减少每次都通过隧道重新拉取大素材导致的卡顿。API、QQ 与用户音频不缓存。 */
'use strict';

const VERSION = 'auramemo-shell-20261205v2';
const SHELL = [  '/',
  '/index.html',
  '/liquid.html',
  '/pages/login.html',
  '/pages/discover.html',
  '/pages/community.html',
  '/pages/diary.html',
  '/pages/profile.html',
  '/pages/player.html',
  '/pages/favorites.html',
  '/pages/playlists.html',
  '/pages/admin.html',
  '/assets/css/glass.css',
  '/assets/css/collections.css',
  '/assets/css/home-2026.css',
  '/assets/css/liquid.css',
  '/assets/css/pages.css',
  '/assets/css/player-2026.css',
  '/assets/css/light-refine.css',
  '/assets/css/theme-light.css',
  '/assets/fonts/aura-fonts.css',
  '/assets/fonts/marcellus-400.woff2',
  '/assets/fonts/space-grotesk-400.woff2',
  '/assets/fonts/space-grotesk-500.woff2',
  '/assets/fonts/instrument-serif-400.woff2',
  '/assets/fonts/instrument-serif-400-italic.woff2',
  '/assets/fonts/barlow-300.woff2',
  '/assets/fonts/barlow-400.woff2',
  '/assets/fonts/barlow-500.woff2',
  '/assets/fonts/barlow-600.woff2',
  '/assets/js/aura-api.js',
  '/assets/js/aura-audio.js',
  '/assets/js/aura-cloud-recs.js',
  '/assets/js/aura-data.js',
  '/assets/js/aura-theme.js',
  '/assets/js/aura-recs.js',
  '/assets/js/theme-init.js',
  '/assets/js/aura-player.js',
  '/assets/js/aura-qq-login.js',
  '/assets/js/aura-router.js',
  '/assets/js/aura-store.js',
  '/assets/js/aura-ui.js',
  '/assets/media/kaleido-pink.webp',
  '/assets/media/kaleido-pink-haze.webp',
  '/assets/media/aura-mark.svg',
  '/assets/img/star-neon.webp',
  '/assets/img/star-mandala.svg',
  '/assets/img/player-bg-dark-2026.webp',
  '/assets/img/player-bg-light-2026.webp',
  '/media/reference-space.mp4',
  '/assets/vendor/three/build/three.module.js',
  '/assets/vendor/three/examples/jsm/controls/OrbitControls.js',
  '/assets/vendor/three/examples/jsm/postprocessing/EffectComposer.js',
  '/assets/vendor/three/examples/jsm/postprocessing/MaskPass.js',
  '/assets/vendor/three/examples/jsm/postprocessing/Pass.js',
  '/assets/vendor/three/examples/jsm/postprocessing/RenderPass.js',
  '/assets/vendor/three/examples/jsm/postprocessing/ShaderPass.js',
  '/assets/vendor/three/examples/jsm/postprocessing/UnrealBloomPass.js',
  '/assets/vendor/three/examples/jsm/shaders/CopyShader.js',
  '/assets/vendor/three/examples/jsm/shaders/FXAAShader.js',
  '/assets/vendor/three/examples/jsm/shaders/LuminosityHighPassShader.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.allSettled(SHELL.map((url) => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isDynamic(url) {
  return url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/database/')
    || url.pathname.startsWith('/QQMusicApi/')
    || url.pathname === '/sw.js';
}

function isAudio(url) {
  return url.pathname.startsWith('/media/') && !/reference-space\.mp4$/.test(url.pathname);
}

async function networkFirst(request) {
  const cache = await caches.open(VERSION);
  const url = new URL(request.url);
  const docKey = new Request(url.origin + url.pathname);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) cache.put(docKey, fresh.clone()).catch(() => {});
    return fresh;
  } catch (err) {
    const cached = await cache.match(docKey, { ignoreSearch: true });
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(VERSION);
  /* 不能 ignoreSearch：CSS/JS 靠 ?v= 做版本失效，忽略 query 会把旧版
     资源在现代资源版本下继续返回。精确匹配 request，版本变了才会回源。 */
  const cached = await cache.match(request);
  if (cached) return cached;
  const fresh = await fetch(request);
  if (fresh && fresh.ok) cache.put(request, fresh.clone()).catch(() => {});
  return fresh;
}

/* 站点自己的 CSS / JS 不长期吃缓存：以前这里走 cache-first，改了样式或脚本
   只要 ?v= 没变，桌面壳和网页端都会一直用旧文件（1.1.22 的液态首页布局
   修复就是这么被吞掉的）。改成网络优先、离线回退缓存。 */
async function networkFirstAsset(request) {
  const cache = await caches.open(VERSION);
  try {
    const fresh = await fetch(request, { cache: 'no-cache' });
    if (fresh && fresh.ok) cache.put(request, fresh.clone()).catch(() => {});
    return fresh;
  } catch (err) {
    const cached = (await cache.match(request)) || (await cache.match(request, { ignoreSearch: true }));
    if (cached) return cached;
    throw err;
  }
}

/* 体积大、几乎不动的素材：webp / 视频 / 字体 / Three.js 继续吃本地缓存 */
function isHeavyAsset(url) {
  return url.pathname.startsWith('/assets/media/')
    || url.pathname.startsWith('/assets/img/')
    || url.pathname.startsWith('/assets/fonts/')
    || url.pathname.startsWith('/assets/vendor/')
    || url.pathname === '/media/reference-space.mp4';
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isDynamic(url) || isAudio(url)) return;

  if (request.destination === 'document') {
    event.respondWith(networkFirst(request));
  } else if (isHeavyAsset(url)) {
    event.respondWith(cacheFirst(request));
  } else {
    event.respondWith(networkFirstAsset(request));
  }
});




















