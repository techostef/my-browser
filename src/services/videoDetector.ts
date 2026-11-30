/**
 * Maps DASH .m4s segment requests to the blob: URL of the <video> playing
 * them. Interpolated into VIDEO_DETECTOR_JS.
 */
export const MATCHING_M4S = `
  var m4sToBlob = {};
  var blobToM4s = {};
  // blobUrl -> { segmentDir: true }. RN only needs one segment per
  // variant/track to identify the playlist, so post once per directory
  // instead of once per segment.
  var reportedM4sDirs = {};

  function findPlayingBlobUrl() {
    try {
      var vids = document.querySelectorAll('video');
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        var vsrc = v.currentSrc || v.src || '';
        if (vsrc.indexOf('blob:') === 0 && !v.paused && v.readyState > 0) {
          return vsrc;
        }
      }
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        var vsrc = v.currentSrc || v.src || '';
        if (vsrc.indexOf('blob:') === 0) {
          return vsrc;
        }
      }
    } catch(e) {}
    return '';
  }

  function trackM4sRequest(rawUrl) {
    var blobUrl = findPlayingBlobUrl();
    if (!blobUrl) return;
    var absUrl = rawUrl;
    try { absUrl = new URL(rawUrl, window.location.href).href; } catch(e) {}
    if (m4sToBlob[absUrl] === blobUrl) return;
    m4sToBlob[absUrl] = blobUrl;
    if (!blobToM4s[blobUrl]) blobToM4s[blobUrl] = [];
    if (blobToM4s[blobUrl].indexOf(absUrl) === -1) {
      blobToM4s[blobUrl].push(absUrl);
    }
    var dir = absUrl.split('?')[0];
    dir = dir.substring(0, dir.lastIndexOf('/') + 1);
    if (!reportedM4sDirs[blobUrl]) reportedM4sDirs[blobUrl] = {};
    if (reportedM4sDirs[blobUrl][dir]) return;
    reportedM4sDirs[blobUrl][dir] = true;
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'M4S_BLOB_MATCH',
          payload: { m4sUrl: absUrl, blobUrl: blobUrl }
        }));
      }
    } catch(e) {}
  }

  window.__getM4sForBlob = function(blobUrl) {
    return blobToM4s[blobUrl] || [];
  };

  window.__getBlobForM4s = function(m4sUrl) {
    var abs = m4sUrl;
    try { abs = new URL(m4sUrl, window.location.href).href; } catch(e) {}
    return m4sToBlob[abs] || '';
  };
`

export const VIDEO_DETECTOR_JS = `
(function() {
  'use strict';

  // JavaScript injected into every frame of the WebView: detects <video>
  // elements and network video URLs, and coordinates fullscreen/extraction.

  // Prevent double-injection
  if (window.__VIDEO_DETECTOR_INSTALLED__) return;
  window.__VIDEO_DETECTOR_INSTALLED__ = true;

  // Must come after the guard: a re-injection would otherwise replace
  // window.__getM4sForBlob with empty maps while the original XHR/fetch
  // hooks keep writing to the old ones.
  ${MATCHING_M4S}

  // Cross-frame fullscreen coordination.
  //   __RN_FS_QUERY: if this frame has a playing <video>, fullscreen it
  //     locally (position:fixed at top z-index) and notify window.top —
  //     the top frame will make the outer iframe element full-viewport.
  //     Also starts a VIDEO_STATE interval so the RN player controller
  //     gets time/duration/play-state updates.
  //   __RN_FS_EXIT: restore any video this frame fullscreened, stop the
  //     state interval, forward to child iframes.
  //   __RN_FS_TOGGLE_PLAY / TOGGLE_MUTE / SEEK / SKIP_BACK / SKIP_FORWARD:
  //     control commands from the RN player controller. Each frame acts
  //     locally if it owns the fullscreened video, otherwise forwards.
  try {
    var fsStateInterval = null;
    function startStateInterval() {
      if (fsStateInterval) clearInterval(fsStateInterval);
      fsStateInterval = setInterval(function() {
        var el = document.querySelector('.__rn-iframe-playing');
        if (!el) {
          clearInterval(fsStateInterval);
          fsStateInterval = null;
          return;
        }
        try {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'VIDEO_STATE',
            currentTime: el.currentTime || 0,
            duration: isFinite(el.duration) ? el.duration : 0,
            paused: el.paused,
            muted: el.muted,
          }));
        } catch(_) {}
      }, 250);
    }
    function stopStateInterval() {
      if (fsStateInterval) { clearInterval(fsStateInterval); fsStateInterval = null; }
    }
    function forwardToChildren(message) {
      var ifr = document.querySelectorAll('iframe');
      for (var i = 0; i < ifr.length; i++) {
        try { ifr[i].contentWindow.postMessage(message, '*'); } catch(_) {}
      }
    }
    // Hide every element that isn't on the target's ancestor chain. Used
    // both for the video element (in the leaf frame) and for the iframe
    // element that a descendant responded through (in intermediate frames).
    // Only the display property is saved and restored: virtualized pages
    // (x.com timeline) keep writing inline styles such as transform while
    // fullscreen, and restoring a whole cssText snapshot would undo them.
    function hideAroundNode(target) {
      var node = target;
      while (node && node.parentElement) {
        var siblings = node.parentElement.children;
        for (var s = 0; s < siblings.length; s++) {
          var sib = siblings[s];
          if (sib === node) continue;
          if (!sib.dataset || sib.dataset.rnFsHidden === '1') continue;
          sib.dataset.rnFsHidden = '1';
          sib.dataset.rnFsOrigDisplay = sib.style.getPropertyValue('display');
          sib.dataset.rnFsOrigDisplayPrio = sib.style.getPropertyPriority('display');
          sib.style.setProperty('display', 'none', 'important');
        }
        node = node.parentElement;
        if (node === document.documentElement) break;
      }
    }
    // position:fixed is relative to (or clipped by) the nearest ancestor
    // with one of these set, not the viewport; neutralise them so a fixed
    // element covers the screen. Saves each overridden inline value for
    // restoreFsHidden. Maps property -> neutral value.
    var CONTAINING_BLOCK_PROPS = {
      'transform': 'none', 'translate': 'none', 'rotate': 'none', 'scale': 'none',
      // preserve-3d alone makes an ancestor the fixed containing block
      // (xhamster's #video_box), clipping the video to the inline player.
      'transform-style': 'flat',
      'filter': 'none', 'perspective': 'none', 'contain': 'none',
      'will-change': 'auto', 'backdrop-filter': 'none', '-webkit-backdrop-filter': 'none',
      'clip-path': 'none', 'mask-image': 'none', '-webkit-mask-image': 'none',
      'container-type': 'normal', 'content-visibility': 'visible'
    };
    function clearAncestorContainment(target) {
      var node = target.parentElement;
      while (node && node.dataset) {
        var cs = window.getComputedStyle(node);
        var saved = node.dataset.rnFsAnc ? JSON.parse(node.dataset.rnFsAnc) : {};
        var changed = false;
        for (var prop in CONTAINING_BLOCK_PROPS) {
          var val = cs.getPropertyValue(prop);
          if (!val || val === 'none' || val === 'auto' || val === 'normal' || val === 'visible' || val === 'flat') continue;
          if (!(prop in saved)) {
            saved[prop] = [node.style.getPropertyValue(prop), node.style.getPropertyPriority(prop)];
          }
          node.style.setProperty(prop, CONTAINING_BLOCK_PROPS[prop], 'important');
          changed = true;
        }
        if (changed) node.dataset.rnFsAnc = JSON.stringify(saved);
        node = node.parentElement;
      }
      // Safety net for a cause not listed above: if the target still isn't
      // what sits at the middle of the screen, an ancestor is clipping it,
      // so open every clipping ancestor's overflow.
      try {
        var hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        if (hit && hit !== target && !target.contains(hit)) {
          for (var anc = target.parentElement; anc && anc.dataset; anc = anc.parentElement) {
            if (anc === document.body || anc === document.documentElement) break;
            var ov = window.getComputedStyle(anc);
            if (ov.overflowX === 'visible' && ov.overflowY === 'visible') continue;
            var savedOv = anc.dataset.rnFsAnc ? JSON.parse(anc.dataset.rnFsAnc) : {};
            if (!('overflow' in savedOv)) {
              savedOv['overflow'] = [anc.style.getPropertyValue('overflow'), anc.style.getPropertyPriority('overflow')];
            }
            anc.style.setProperty('overflow', 'visible', 'important');
            anc.dataset.rnFsAnc = JSON.stringify(savedOv);
          }
        }
      } catch(_) {}
    }
    // Undo hideAroundNode and clearAncestorContainment, then put the page
    // back where it was scrolled (hiding everything collapses its height).
    function restoreFsHidden() {
      var hidden = document.querySelectorAll('[data-rn-fs-hidden="1"]');
      for (var h = 0; h < hidden.length; h++) {
        var el = hidden[h];
        var display = el.dataset.rnFsOrigDisplay || '';
        if (display) el.style.setProperty('display', display, el.dataset.rnFsOrigDisplayPrio || '');
        else el.style.removeProperty('display');
        delete el.dataset.rnFsHidden;
        delete el.dataset.rnFsOrigDisplay;
        delete el.dataset.rnFsOrigDisplayPrio;
      }
      var ancs = document.querySelectorAll('[data-rn-fs-anc]');
      for (var a = 0; a < ancs.length; a++) {
        var anc = ancs[a];
        try {
          var saved = JSON.parse(anc.dataset.rnFsAnc);
          for (var prop in saved) {
            if (saved[prop][0]) anc.style.setProperty(prop, saved[prop][0], saved[prop][1] || '');
            else anc.style.removeProperty(prop);
          }
        } catch(_) {}
        delete anc.dataset.rnFsAnc;
      }
      if (typeof window.__rnFsScrollY === 'number') {
        var y = window.__rnFsScrollY;
        window.__rnFsScrollY = null;
        try { window.scrollTo(0, y); } catch(_) {}
      }
    }
    window.__rnHideAroundNode = hideAroundNode;
    window.__rnClearAncestorContainment = clearAncestorContainment;
    window.__rnRestoreFsHidden = restoreFsHidden;
    // Picks the video to fullscreen: the first playing one, or — when
    // allowPaused — the largest visible video that has loaded metadata.
    window.__rnPickVideo = function(allowPaused) {
      var vids = document.querySelectorAll('video');
      for (var i = 0; i < vids.length; i++) {
        if (!vids[i].paused) return vids[i];
      }
      if (!allowPaused) return null;
      var best = null, bestArea = 0;
      for (var j = 0; j < vids.length; j++) {
        var r = vids[j].getBoundingClientRect();
        var area = r.width * r.height;
        if (vids[j].readyState > 0 && area > bestArea) { best = vids[j]; bestArea = area; }
      }
      return best;
    };
    // Restores whatever this (top) frame fullscreened — the iframe path or
    // the top-frame video path. Returns true if something was restored.
    window.__rnExitFullscreen = function(pause) {
      var fsIframe = document.querySelector('iframe[data-rn-fullscreen="1"]');
      if (fsIframe) {
        try { fsIframe.contentWindow.postMessage({ type: '__RN_FS_EXIT' }, '*'); } catch(_) {}
        restoreFsHidden();
        fsIframe.setAttribute('style', fsIframe.dataset.rnOrigStyle || '');
        delete fsIframe.dataset.rnFullscreen;
        delete fsIframe.dataset.rnOrigStyle;
        return true;
      }
      if (document.querySelector('.__rn-playing')) {
        if (window.__rnVideoStateInterval) { clearInterval(window.__rnVideoStateInterval); window.__rnVideoStateInterval = null; }
        window.__removeVideoPlayingStyles && window.__removeVideoPlayingStyles(pause);
        return true;
      }
      return false;
    };
    window.addEventListener('message', function(e) {
      if (!e || !e.data || typeof e.data !== 'object') return;
      var type = e.data.type;
      if (type === '__RN_FS_QUERY') {
        var queryId = e.data.id;
        var allowPaused = !!e.data.allowPaused;
        var v = window.__rnPickVideo(allowPaused);
        if (v) {
          if (!v.dataset.rnIframeFsOrig) {
            v.dataset.rnIframeFsOrig = v.getAttribute('style') || '';
          }
          v.style.cssText = 'position:fixed!important;top:0!important;left:0!important;width:100vw!important;height:100vh!important;z-index:2147483647!important;background:black!important;object-fit:contain!important;margin:0!important;padding:0!important;';
          v.classList.add('__rn-iframe-playing');
          hideAroundNode(v);
          clearAncestorContainment(v);
          startStateInterval();
          try {
            if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
              window.ReactNativeWebView.postMessage(JSON.stringify({
                type: 'VIDEO_PLAYING',
                payload: { src: v.currentSrc || v.src || '', poster: v.poster || '' }
              }));
            }
          } catch(_) {}
          // Reply to our parent — intermediate frames also need to know
          // (so they can hide their own UI around the iframe that led
          // here). The message bubbles up the chain to the top frame.
          if (window.parent !== window) {
            try { window.parent.postMessage({ type: '__RN_FS_HAS_PLAYING', id: queryId }, '*'); } catch(_) {}
          }
          return;
        }
        forwardToChildren({ type: '__RN_FS_QUERY', id: queryId, allowPaused: allowPaused });
      } else if (type === '__RN_FS_HAS_PLAYING') {
        // A descendant frame replied: hide our own UI around the child
        // iframe that produced this response, then forward up the chain.
        var queryId2 = e.data.id;
        if (e.source) {
          var ifs = document.querySelectorAll('iframe');
          for (var ii = 0; ii < ifs.length; ii++) {
            if (ifs[ii].contentWindow === e.source) {
              hideAroundNode(ifs[ii]);
              break;
            }
          }
        }
        // In the top frame window.parent === window — forwarding there would
        // re-deliver this message to ourselves forever.
        if (window.parent !== window) {
          try { window.parent.postMessage({ type: '__RN_FS_HAS_PLAYING', id: queryId2 }, '*'); } catch(_) {}
        }
      } else if (type === '__RN_FS_EXIT') {
        var fsVids = document.querySelectorAll('.__rn-iframe-playing');
        for (var k = 0; k < fsVids.length; k++) {
          var fv = fsVids[k];
          fv.setAttribute('style', fv.dataset.rnIframeFsOrig || '');
          fv.classList.remove('__rn-iframe-playing');
          delete fv.dataset.rnIframeFsOrig;
        }
        // Un-hide everything this frame hid.
        restoreFsHidden();
        stopStateInterval();
        forwardToChildren({ type: '__RN_FS_EXIT' });
      } else if (
        type === '__RN_FS_TOGGLE_PLAY' ||
        type === '__RN_FS_TOGGLE_MUTE' ||
        type === '__RN_FS_SEEK' ||
        type === '__RN_FS_SKIP_BACK' ||
        type === '__RN_FS_SKIP_FORWARD'
      ) {
        var target = document.querySelector('.__rn-iframe-playing');
        if (target) {
          if (type === '__RN_FS_TOGGLE_PLAY') {
            if (target.paused) { try { target.play().catch(function(){}); } catch(_) {} }
            else target.pause();
          } else if (type === '__RN_FS_TOGGLE_MUTE') {
            target.muted = !target.muted;
          } else if (type === '__RN_FS_SEEK') {
            target.currentTime = e.data.time || 0;
          } else if (type === '__RN_FS_SKIP_BACK') {
            target.currentTime = Math.max(0, target.currentTime - 10);
          } else if (type === '__RN_FS_SKIP_FORWARD') {
            target.currentTime = Math.min(target.duration || 0, target.currentTime + 10);
          }
          return;
        }
        forwardToChildren(e.data);
      }
    });
  } catch(e) {}

  const SCAN_INTERVAL_MS = 500;
  const detectedUrls = new Set();
  var lastM3u8Url = '';

  // RN discards these logs (it only keeps [FULLSCREEN]), so don't pay for
  // the bridge round-trip unless debugging the detector.
  var DETECTOR_DEBUG = false;
  function log(msg) {
    // console.log('[VideoDetector] ' + msg);
    if (!DETECTOR_DEBUG) return;
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'DETECTOR_LOG',
          payload: msg
        }));
      }
    } catch(e) {}
  }

  function postToRN(message) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(message));
      }
    } catch(e) {}
  }

  // pause=true pauses the video; otherwise playback continues inline.
  // The video was styled in place (never moved), so only its attributes
  // and the elements hidden around it need restoring.
  window.__removeVideoPlayingStyles = function(pause) {
    window.__rnFsVideo = null;
    try {
      var vids = document.querySelectorAll('.__rn-playing');
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        if (pause === true) { try { v.pause(); } catch(_) {} }
        if (v.dataset.rnOrigHadControls === '1') v.setAttribute('controls', '');
        v.setAttribute('style', v.dataset.rnOrigStyle || '');
        v.classList.remove('__rn-playing');
        delete v.dataset.rnOrigStyle;
        delete v.dataset.rnOrigHadControls;
      }
    } catch(e) {}
    try { window.__rnRestoreFsHidden && window.__rnRestoreFsHidden(); } catch(e) {}
  };

  function classifyUrl(url) {
    if (!url) return 'unknown';
    var lower = url.toLowerCase();
    if (lower.startsWith('blob:')) return 'blob';
    if (lower.includes('m3u8')) return 'hls';
    if (lower.includes('.mpd') || lower.includes('application/dash')) return 'dash';
    // .m4s files are DASH segment fragments — not standalone videos, skip them
    if (lower.includes('.m4s')) return 'unknown';
    if (lower.includes('.mp4') || lower.includes('video/mp4')) return 'mp4';
    if (lower.includes('.webm') || lower.includes('video/webm')) return 'webm';
    // x.com / Twitter video CDN often serves mp4 without .mp4 extension
    if (lower.includes('video.twimg.com') && !lower.includes('.m3u8')) return 'mp4';
    return 'unknown';
  }

  function isDownloadable(type) {
    return type === 'mp4' || type === 'webm';
  }

  function toAbsoluteUrl(url) {
    if (!url) return url;
    try {
      return new URL(url, window.location.href).href;
    } catch(e) {
      return url;
    }
  }

  function extractVideoSources(videoEl) {
    var sources = [];

    // Direct src attribute
    if (videoEl.src && videoEl.src.trim() !== '') {
      sources.push(videoEl.src);
    }

    // currentSrc (the actually-playing source)
    if (videoEl.currentSrc && videoEl.currentSrc.trim() !== '') {
      sources.push(videoEl.currentSrc);
    }

    // <source> child elements
    var sourceEls = videoEl.querySelectorAll('source');
    for (var i = 0; i < sourceEls.length; i++) {
      if (sourceEls[i].src && sourceEls[i].src.trim() !== '') {
        sources.push(sourceEls[i].src);
      }
    }

    return sources;
  }

  function sendDetectedVideos(urls, source) {
    var newVideos = [];
    for (var i = 0; i < urls.length; i++) {
      var url = toAbsoluteUrl(urls[i]);
      if (!detectedUrls.has(url)) {
        detectedUrls.add(url);
        var type = classifyUrl(url);
        if (type === 'hls') lastM3u8Url = url;
        log('[DETECTED] (' + (source || 'scan') + ') type=' + type + ' url=' + url.substring(0, 150));
        newVideos.push({
          url: url,
          type: type,
          downloadable: isDownloadable(type),
          pageUrl: window.location.href,
          pageTitle: document.title,
          timestamp: Date.now(),
          cookies: document.cookie || ''
        });
      }
    }

    if (newVideos.length > 0 && window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      log('[SENDING] ' + newVideos.length + ' new video(s) to RN');
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'VIDEO_DETECTED',
        payload: newVideos
      }));
    }
  }
  
  // Parse M3U8 attribute string like: KEY="value",KEY2=value2
  function parseM3U8Attributes(attrStr) {
    var result = {};
    var pos = 0;
    var len = attrStr.length;
    while (pos < len) {
      // Skip whitespace and commas
      while (pos < len && (attrStr.charAt(pos) === ',' || attrStr.charAt(pos) === ' ')) pos++;
      if (pos >= len) break;
      // Read key
      var eqIdx = attrStr.indexOf('=', pos);
      if (eqIdx === -1) break;
      var key = attrStr.substring(pos, eqIdx).trim();
      pos = eqIdx + 1;
      // Read value (quoted or unquoted)
      var value = '';
      if (pos < len && attrStr.charAt(pos) === '"') {
        pos++; // skip opening quote
        var closeQuote = attrStr.indexOf('"', pos);
        if (closeQuote === -1) closeQuote = len;
        value = attrStr.substring(pos, closeQuote);
        pos = closeQuote + 1;
      } else {
        var commaIdx = attrStr.indexOf(',', pos);
        if (commaIdx === -1) commaIdx = len;
        value = attrStr.substring(pos, commaIdx).trim();
        pos = commaIdx;
      }
      result[key] = value;
    }
    return result;
  }
  // ==============================================
  
  // ===== M3U8 PLAYLIST PARSE (from intercepted responses) =====
  var m3u8Parsed = {};
  function parseM3U8Content(m3u8Url, text) {
    if (!text || m3u8Parsed[m3u8Url]) return;
    log('[M3U8] m3u8Url :' + JSON.stringify(m3u8Url));
    m3u8Parsed[m3u8Url] = true;

    var isMaster = text.indexOf('#EXT-X-STREAM-INF') !== -1;
    var variants = [];
    var audioTracks = [];
    var subtitleTracks = [];

    if (isMaster) {
      // === MASTER PLAYLIST: parse variants and media tracks ===
      log('[M3U8] Parsing master playlist (' + text.length + ' chars) from ' + m3u8Url.substring(0, 100));
      var lines = text.split(String.fromCharCode(10));
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line.indexOf('#EXT-X-MEDIA:') === 0) {
          var mediaAttrs = parseM3U8Attributes(line.substring(13));
          var track = {
            type: mediaAttrs['TYPE'] || '',
            groupId: mediaAttrs['GROUP-ID'] || '',
            name: mediaAttrs['NAME'] || '',
            language: mediaAttrs['LANGUAGE'] || undefined,
            uri: mediaAttrs['URI'] || undefined,
            default: mediaAttrs['DEFAULT'] === 'YES',
            autoselect: mediaAttrs['AUTOSELECT'] === 'YES'
          };
          if (track.type === 'AUDIO') audioTracks.push(track);
          else if (track.type === 'SUBTITLES') subtitleTracks.push(track);
        }
        if (line.indexOf('#EXT-X-STREAM-INF:') === 0) {
          var attrs = parseM3U8Attributes(line.substring(18));
          var variantUri = '';
          for (var j = i + 1; j < lines.length; j++) {
            var nextLine = lines[j].trim();
            if (nextLine && nextLine.charAt(0) !== '#') {
              variantUri = nextLine;
              break;
            }
          }
          variants.push({
            bandwidth: parseInt(attrs['BANDWIDTH'] || '0', 10),
            averageBandwidth: attrs['AVERAGE-BANDWIDTH'] ? parseInt(attrs['AVERAGE-BANDWIDTH'], 10) : undefined,
            resolution: attrs['RESOLUTION'] || undefined,
            codecs: attrs['CODECS'] || undefined,
            audio: attrs['AUDIO'] || undefined,
            subtitles: attrs['SUBTITLES'] || undefined,
            uri: variantUri
          });
        }
      }
      log('[M3U8] Parsed master: ' + variants.length + ' variants, ' + audioTracks.length + ' audio, ' + subtitleTracks.length + ' subs');
    }

    var mediaSegments = [];
    var mediaTargetDuration = 0;
    var mediaSequence = 0;
    if (!isMaster) {
      // === MEDIA PLAYLIST: parse segment list ===
      log('[M3U8] Parsing media playlist (' + text.length + ' chars) from ' + m3u8Url.substring(0, 100));
      var mLines = text.split(String.fromCharCode(10));
      var pendingDuration = 0;
      for (var mi = 0; mi < mLines.length; mi++) {
        var mLine = mLines[mi].trim();
        if (mLine.indexOf('#EXT-X-TARGETDURATION:') === 0) {
          mediaTargetDuration = parseInt(mLine.substring(22), 10);
        } else if (mLine.indexOf('#EXT-X-MEDIA-SEQUENCE:') === 0) {
          mediaSequence = parseInt(mLine.substring(22), 10);
        } else if (mLine.indexOf('#EXTINF:') === 0) {
          pendingDuration = parseFloat(mLine.substring(8));
        } else if (mLine && mLine.charAt(0) !== '#') {
          mediaSegments.push({ uri: mLine, duration: pendingDuration });
          pendingDuration = 0;
        }
      }
      log('[M3U8] Parsed media: ' + mediaSegments.length + ' segments, targetDuration=' + mediaTargetDuration + ', seq=' + mediaSequence);
    }

    // Send for master playlists with tracks/variants, or any media playlist
    if (variants.length > 0 || audioTracks.length > 0 || subtitleTracks.length > 0 || !isMaster) {
      lastM3u8Url = m3u8Url;
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'M3U8_INFO',
          payload: {
            url: m3u8Url,
            type: 'hls',
            pageUrl: window.location.href,
            pageTitle: document.title,
            timestamp: Date.now(),
            cookies: document.cookie || '',
            hlsInfo: {
              url: m3u8Url,
              isMaster: isMaster,
              variants: variants,
              audioTracks: audioTracks,
              subtitleTracks: subtitleTracks,
              mediaSegments: isMaster ? undefined : mediaSegments,
              mediaTargetDuration: isMaster ? undefined : mediaTargetDuration,
              mediaSequence: isMaster ? undefined : mediaSequence
            }
          }
        }));
      }
    }
  }

  function isM3U8Url(url) {
    return url && url.toLowerCase().indexOf('.m3u8') !== -1;
  }

  // Network URLs worth reporting. Individual DASH .m4s segments are
  // fragments, not full videos, so they're excluded.
  function isVideoRequestUrl(lower) {
    if (lower.includes('.m4s')) return false;
    return lower.includes('.mp4') || lower.includes('.webm') || lower.includes('.m3u8') ||
        lower.includes('.mpd') || lower.includes('application/dash') ||
        lower.includes('video/') || lower.includes('mime=video') ||
        lower.includes('video.twimg.com') || lower.includes('/ext_tw_video/');
  }

  // Per-element loadedmetadata listener: fires when the browser confirms
  // currentSrc is actually playable. If the element's URL changed since it
  // was first detected (e.g. quality negotiation, redirect, signed-URL refresh),
  // report the updated URL and signal RN to replace the stale one.
  function attachVideoListeners(vEl) {
    if (vEl.__detectorAttached) return;
    vEl.__detectorAttached = true;
    vEl.addEventListener('loadedmetadata', function() {
      try {
        var cur = vEl.currentSrc;
        if (!cur || cur.trim() === '') return;
        var url = toAbsoluteUrl(cur);
        var prev = vEl.__detectorLastUrl || null;
        if (url === prev) return;
        vEl.__detectorLastUrl = url;
        var type = classifyUrl(url);
        if (type === 'unknown') return;
        if (!detectedUrls.has(url)) detectedUrls.add(url);
        var payload = {
          url: url, type: type, downloadable: isDownloadable(type),
          pageUrl: window.location.href, pageTitle: document.title,
          timestamp: Date.now(), cookies: document.cookie || ''
        };
        if (prev && prev !== url) payload.replacesUrl = prev;
        log('[SENDING] confirmed url=' + url.substring(0, 100) + (prev && prev !== url ? ' replaces=' + prev.substring(0, 80) : ''));
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'VIDEO_DETECTED',
          payload: [payload]
        }));
      } catch(e) {}
    });
    // A background video must not overwrite the one currently fullscreened.
    function otherFullscreenActive() {
      var fs = document.querySelectorAll('.__rn-playing, .__rn-iframe-playing');
      for (var i = 0; i < fs.length; i++) { if (fs[i] !== vEl) return true; }
      return false;
    }
    vEl.addEventListener('play', function() {
      var src = vEl.currentSrc || vEl.src || '';
      log('[VIDEO_PLAYING] src=' + src.substring(0, 120) + ' lastM3u8Url=' + lastM3u8Url.substring(0, 120));
      if (otherFullscreenActive()) return;
      postToRN({ type: 'VIDEO_PLAYING', payload: { src: src, poster: vEl.poster || '' } });
    });
    // If already playing when listener was attached (first-load race), report immediately
    if (!vEl.paused && (vEl.currentSrc || vEl.src) && !otherFullscreenActive()) {
      var src = vEl.currentSrc || vEl.src || '';
      postToRN({ type: 'VIDEO_PLAYING', payload: { src: src, poster: vEl.poster || '' } });
    }
  }

  var scanCount = 0;
  function scanForVideos() {
    var videos = document.querySelectorAll('video');
    // Only log first scan or when videos found, to avoid flooding
    if (scanCount === 0 || videos.length > 0) {
      log('[SCAN #' + scanCount + '] Found ' + videos.length + ' <video> element(s) on page');
    }
    scanCount++;
    var allUrls = [];
    for (var i = 0; i < videos.length; i++) {
      var vEl = videos[i];
      var sources = extractVideoSources(vEl);
      allUrls = allUrls.concat(sources);
      if (!vEl.__detectorLastUrl) {
        var initSrc = vEl.currentSrc || vEl.src || '';
        if (initSrc) vEl.__detectorLastUrl = toAbsoluteUrl(initSrc);
      }
      attachVideoListeners(vEl);
    }

    // Also look for iframes that might contain videos (same-origin only)
    try {
      var iframes = document.querySelectorAll('iframe');
      for (var j = 0; j < iframes.length; j++) {
        try {
          var iframeDoc = iframes[j].contentDocument || iframes[j].contentWindow.document;
          if (iframeDoc) {
            var iframeVideos = iframeDoc.querySelectorAll('video');
            for (var k = 0; k < iframeVideos.length; k++) {
              var iframeSources = extractVideoSources(iframeVideos[k]);
              allUrls = allUrls.concat(iframeSources);
            }
          }
        } catch(e) {
          // Cross-origin iframe — skip
        }
      }
    } catch(e) {}

    if (allUrls.length > 0) {
      sendDetectedVideos(allUrls, 'dom-scan');
    }
  }

  // Intercept XHR to detect video URLs in network requests
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, rawUrl) {
    // open() also accepts URL objects
    var url = typeof rawUrl === 'string' ? rawUrl : (rawUrl && rawUrl.href) || '';
    if (url) {
      var lower = url.toLowerCase();
      if (isVideoRequestUrl(lower)) {
        log('[XHR] Intercepted video URL: ' + url.substring(0, 150));
        sendDetectedVideos([toAbsoluteUrl(url)], 'xhr');
      }
      if (lower.includes('.m4s')) {
        trackM4sRequest(url);
      }
    }
    return origOpen.apply(this, arguments);
  };

  // Also intercept XHR responses for x.com API that return video variants
  var origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function() {
    var xhr = this;
    xhr.addEventListener('load', function() {
      try {
        var xurl = xhr.responseURL || '';
        // Read M3U8 response bodies from the page's own requests
        if (isM3U8Url(xurl)) {
          var m3u8Body = typeof xhr.responseText === 'string' ? xhr.responseText : '';
          if (m3u8Body) parseM3U8Content(toAbsoluteUrl(xurl), m3u8Body);
        }
        if (xurl.includes('/TweetDetail') || xurl.includes('/TweetResultByRestId') ||
            xurl.includes('/UserTweets') || xurl.includes('/HomeTimeline') ||
            xurl.includes('/SearchTimeline') || xurl.includes('/ListLatestTweets') ||
            xurl.includes('/Bookmarks') || xurl.includes('/Likes') ||
            (xurl.includes('graphql') && (xurl.includes('Tweet') || xurl.includes('timeline') || xurl.includes('Timeline')))) {
          var body = typeof xhr.responseText === 'string' ? xhr.responseText : '';
          var videoUrls = extractVideoUrlsFromJson(body);
          if (videoUrls.length > 0) {
            log('[XHR RESPONSE] Found ' + videoUrls.length + ' video URL(s) in API response');
            sendDetectedVideos(videoUrls, 'xhr-api-response');
          }
        }
      } catch(e) {
        log('[XHR RESPONSE ERROR] ' + e.message);
      }
    });
    return origXhrSend.apply(this, arguments);
  };

  // Helper: extract video URLs from x.com/Twitter API JSON responses
  // Uses indexOf instead of regex to avoid escaping issues inside template literal
  function extractVideoUrlsFromJson(text) {
    var urls = [];
    var BSLASH = String.fromCharCode(92);  // backslash
    var QUOTE = String.fromCharCode(34);   // double quote
    var CDN = 'video.twimg.com';
    try {
      var pos = 0;
      while (true) {
        pos = text.indexOf(CDN, pos);
        if (pos === -1) break;
        // Walk backwards to find 'http'
        var start = text.lastIndexOf('http', pos);
        if (start === -1 || pos - start > 200) { pos++; continue; }
        // Walk forward to find end of URL (stop at unescaped quote, space, angle bracket)
        var end = pos + CDN.length;
        while (end < text.length) {
          var ch = text.charAt(end);
          if (ch === QUOTE || ch === ' ' || ch === '<' || ch === '>') break;
          // Skip escaped chars like \/ in JSON
          if (ch === BSLASH && end + 1 < text.length) {
            end += 2;
            continue;
          }
          end++;
        }
        var rawUrl = text.substring(start, end);
        // Unescape JSON-escaped forward slashes:  \/ -> /
        var escaped = BSLASH + '/';
        while (rawUrl.indexOf(escaped) !== -1) {
          rawUrl = rawUrl.split(escaped).join('/');
        }
        // Also unescape other JSON escapes
        var escaped2 = BSLASH + BSLASH;
        while (rawUrl.indexOf(escaped2) !== -1) {
          rawUrl = rawUrl.split(escaped2).join(BSLASH);
        }
        if (rawUrl.indexOf('.mp4') !== -1 && urls.indexOf(rawUrl) === -1) {
          urls.push(rawUrl);
          log('[JSON URL] ' + rawUrl.substring(0, 120));
        }
        pos = end;
      }
    } catch(e) {
      log('[extractVideoUrlsFromJson] Error: ' + e.message);
    }
    return urls;
  }

  // Intercept fetch to detect video URLs
  var origFetch = window.fetch;
  window.fetch = function(input) {
    // input may be a string, a Request (.url) or a URL object (.href)
    var url = typeof input === 'string' ? input : (input && (input.url || input.href)) || '';
    if (url) {
      var lower = url.toLowerCase();
      if (isVideoRequestUrl(lower)) {
        log('[FETCH] Intercepted video URL: ' + url.substring(0, 150));
        sendDetectedVideos([toAbsoluteUrl(url)], 'fetch');
      }
      if (lower.includes('.m4s')) {
        trackM4sRequest(url);
      }
    }
    // Also inspect fetch responses for x.com API video data and M3U8 playlists
    var fetchPromise = origFetch.apply(this, arguments);
    var isM3U8 = isM3U8Url(url);
    var isXApi = url && (
      url.includes('/TweetDetail') || url.includes('/TweetResultByRestId') ||
      url.includes('/UserTweets') || url.includes('/HomeTimeline') ||
      url.includes('/SearchTimeline') || url.includes('/ListLatestTweets') ||
      url.includes('/Bookmarks') || url.includes('/Likes') ||
      (url.includes('graphql') && (url.includes('Tweet') || url.includes('timeline') || url.includes('Timeline'))) ||
      (url.includes('api') && url.includes('tweet')) ||
      url.includes('video.twimg.com')
    );
    if (isM3U8 || isXApi) {
      fetchPromise.then(function(response) {
        try {
          var cloned = response.clone();
          cloned.text().then(function(body) {
            // Parse M3U8 response body
            if (isM3U8 && body) {
              parseM3U8Content(toAbsoluteUrl(url), body);
            }
            if (isXApi) {
              var videoUrls = extractVideoUrlsFromJson(body);
              if (videoUrls.length > 0) {
                log('[FETCH RESPONSE] Found ' + videoUrls.length + ' video URL(s) in API response');
                sendDetectedVideos(videoUrls, 'fetch-api-response');
              }
            }
          }).catch(function(e) {});
        } catch(e) {}
      }).catch(function(e) {});
    }
    return fetchPromise;
  };

  log('[INIT] Network & MSE hooks installed (before content loaded)');

  // When RN re-injects after load (the onPageStarted injection missed this
  // document), the player may already have requested its playlist before
  // the hooks above existed. Recover those URLs from resource timing; M3U8
  // bodies are re-fetched so variants/tracks still reach RN.
  function scanPastRequests() {
    try {
      var entries = performance.getEntriesByType('resource');
      for (var i = 0; i < entries.length; i++) {
        var url = entries[i].name || '';
        var lower = url.toLowerCase();
        if (lower.includes('.m4s')) { trackM4sRequest(url); continue; }
        if (!isVideoRequestUrl(lower)) continue;
        var absUrl = toAbsoluteUrl(url);
        sendDetectedVideos([absUrl], 'perf-entries');
        if (isM3U8Url(absUrl) && !m3u8Parsed[absUrl]) {
          (function(u) {
            origFetch(u, { credentials: 'include' }).then(function(r) {
              return r.ok ? r.text() : '';
            }).then(function(body) {
              if (body) parseM3U8Content(u, body);
            }).catch(function() {});
          })(absUrl);
        }
      }
    } catch(e) {}
  }

  // DOM-dependent code must wait for the document to be ready
  function onDomReady() {
    // Watch for DOM changes (dynamically added video elements)
    var observer = new MutationObserver(function(mutations) {
      var shouldScan = false;
      for (var i = 0; i < mutations.length; i++) {
        var mutation = mutations[i];
        if (mutation.addedNodes && mutation.addedNodes.length > 0) {
          for (var j = 0; j < mutation.addedNodes.length; j++) {
            var node = mutation.addedNodes[j];
            if (node.nodeType === Node.ELEMENT_NODE) {
              if (node.tagName === 'VIDEO' || node.querySelector && node.querySelector('video')) {
                shouldScan = true;
                break;
              }
            }
          }
        }
        if (shouldScan) break;
      }
      if (shouldScan) {
        setTimeout(scanForVideos, 500);
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    // Initial scan
    log('[INIT] DOM ready, starting video scans on ' + window.location.href);
    scanForVideos();
    scanPastRequests();

    // Periodic rescan for SPAs and lazy-loaded content
    setInterval(scanForVideos, SCAN_INTERVAL_MS);

    // Notify RN that injection succeeded
    postToRN({
      type: 'PAGE_INFO',
      payload: {
        title: document.title,
        url: window.location.href
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onDomReady);
  } else {
    onDomReady();
  }

  true; // Required to avoid silent failures
})();
`;
