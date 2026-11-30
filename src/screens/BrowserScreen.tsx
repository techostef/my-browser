/** biome-ignore-all lint/correctness/useExhaustiveDependencies: <explanation> */
/** biome-ignore-all lint/suspicious/noFallthroughSwitchClause: <explanation> */
/** biome-ignore-all lint/correctness/noSwitchDeclarations: <explanation> */
/** biome-ignore-all lint/suspicious/useIterableCallbackReturn: <explanation> */
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as FileSystem from "expo-file-system/legacy";
import * as NavigationBar from "expo-navigation-bar";
import * as ScreenOrientation from "expo-screen-orientation";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  DeviceEventEmitter,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  ToastAndroid,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, WebViewNavigation } from "react-native-webview";
import {
  ShouldStartLoadRequest,
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
} from "react-native-webview/lib/WebViewTypes";
import { withErrorBoundary } from "../components/ErrorBoundary";

import Browser from "@/components/Browser";
import CookieManager from "@react-native-cookies/cookies";
import AddressBar from "../components/AddressBar";
import HomePage from "../components/HomePage";
import MangaDownloadModal from "../components/manga/MangaDownloadModal";
import PageErrorView, { PageError } from "../components/PageErrorView";
import PopupBlockedBanner from "../components/PopupBlockedBanner";
import VideoDetectedBanner from "../components/VideoDetectedBanner";
import MediaPlayerModal from "../components/player/MediaPlayerModal";
import type { VideoController } from "../components/player/types";
import VideoControls from "../components/player/VideoControls";
import { useMangaBgWebView } from "../context/MangaBgWebViewContext";
import { useTranslation } from "../i18n";
import { AD_BLOCKER_JS } from "../services/adBlocker";
import {
  MANGA_CHAPTER_LIST_EXTRACTOR_JS,
  MANGA_INDEX_DETECTOR_JS,
  MANGA_PAGE_IMAGES_EXTRACTOR_JS,
} from "../services/mangaDetector";
import {
  chapterFolderPath,
  downloadChapterImages,
  getChapterSizeBytes,
  mangaFolderOf,
  mangaTitleFolderPath,
  sanitizeMangaName,
  saveCoverImage,
} from "../services/mangaDownloadService";
import { applyNetworkConfig } from "../services/networkProxy";
import { POPUP_BLOCKER_JS } from "../services/popupBlocker";
import { VIDEO_DETECTOR_JS } from "../services/videoDetector";
import { useAdActions } from "../store/adStore";
import { useDownloadActions } from "../store/downloadStore";
import { useManga } from "../store/mangaStore";
import {
  isSearchEngineHost,
  useSettings,
  useThemeColors,
} from "../store/settingsStore";
import {
  useActiveTab,
  useActiveTabId,
  useIsTabsReady,
  useTabActions,
  useTabList,
} from "../store/tabStore";
import { DetectedVideo, HlsVariant } from "../types";
import { MangaChapterInfo } from "../types/manga";

const SUPPORTED_MANGA_DOMAINS = ["www.mangaread.org", "mangaread.org"];

const isSearchEngineUrl = (url: string | undefined) => {
  try {
    return isSearchEngineHost(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
};


// Injected into the browser WebView when the user taps Preview on a stream.
// Posts the currentTime of the most-advanced playing video element.
const GET_VIDEO_TIME_JS = `(function(){try{var vids=document.querySelectorAll('video');var t=0;for(var i=0;i<vids.length;i++){if(vids[i].currentTime>t)t=vids[i].currentTime;}window.ReactNativeWebView.postMessage(JSON.stringify({type:'VIDEO_CURRENT_TIME',payload:{time:t}}));}catch(e){}})();true;`;

// Toggles fullscreen for the page's video. Exit is handled by
// window.__rnExitFullscreen (videoDetector). Activation prefers a playing
// video anywhere (top frame, then iframes via postMessage) over a paused one;
// when an iframe replies that it owns the video, that iframe element is made
// to cover the WebView viewport. Posts VIDEO_FULLSCREEN_FAILED if no video.
// Run after a page finishes loading: a reload or navigation replaces the
// document the fullscreen lived in, so if nothing is fullscreened any more
// the RN controls overlay must go too. SPA pushState keeps the document (and
// the fullscreened element), so it is left alone.
const FULLSCREEN_GONE_CHECK_JS = `(function(){
  try {
    if (!document.querySelector('.__rn-playing, iframe[data-rn-fullscreen="1"]')) {
      window.ReactNativeWebView.postMessage(JSON.stringify({type:'VIDEO_FULLSCREEN_CHANGED', payload:{active:false}}));
    }
  } catch(_){}
})(); true;`;

const TOGGLE_FULLSCREEN_JS = `(function(){
  function rnLog(msg) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({type:'DETECTOR_LOG', payload: msg})); } catch(_){}
  }
  function notifyChanged(active) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({type:'VIDEO_FULLSCREEN_CHANGED', payload:{active:active}})); } catch(_){}
  }
  function notifyFailed() {
    rnLog('[FULLSCREEN] no video found');
    try { window.ReactNativeWebView.postMessage(JSON.stringify({type:'VIDEO_FULLSCREEN_FAILED'})); } catch(_){}
  }
  // The video is styled where it is, never moved: React/Vue pages (x.com)
  // re-render when the WebView rotates, and a page-owned node moved to
  // <body> makes that re-render throw or tear the player down, leaving a
  // black, frozen page. Everything around it is hidden instead.
  function fsTopVideo(v) {
    if (!v.dataset.rnOrigStyle) v.dataset.rnOrigStyle = v.getAttribute('style') || '';
    v.dataset.rnOrigHadControls = v.hasAttribute('controls') ? '1' : '0';
    window.__rnFsScrollY = window.scrollY || 0;
    if (window.__rnHideAroundNode) window.__rnHideAroundNode(v);
    v.removeAttribute('controls');
    var fsCss = 'position:fixed!important;top:0!important;left:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;z-index:2147483647!important;transform:none!important;background:black!important;object-fit:contain!important;';
    v.style.cssText = fsCss;
    v.classList.add('__rn-playing');
    window.__rnFsVideo = v;
    // After the video is fixed: this pass checks what sits mid-screen.
    if (window.__rnClearAncestorContainment) window.__rnClearAncestorContainment(v);
    if (window.__rnVideoStateInterval) clearInterval(window.__rnVideoStateInterval);
    window.__rnVideoStateInterval = setInterval(function() {
      // The page removed the player (e.g. re-rendered it after a resize):
      // undo the hiding and tell RN, so its controls overlay goes away
      // instead of covering a dead page.
      if (!v.isConnected) {
        clearInterval(window.__rnVideoStateInterval);
        window.__rnVideoStateInterval = null;
        rnLog('[FULLSCREEN] fullscreened video left the page; exiting');
        if (window.__rnRestoreFsHidden) window.__rnRestoreFsHidden();
        notifyChanged(false);
        return;
      }
      if (window.__rnFsVideo !== v) { clearInterval(window.__rnVideoStateInterval); return; }
      // The page's own framework re-renders on rotation and rewrites the
      // class/style attributes it manages; put ours back, or the controls
      // (which find the video by this class) stop working.
      if (!v.classList.contains('__rn-playing')) v.classList.add('__rn-playing');
      if (v.style.getPropertyValue('position') !== 'fixed') v.style.cssText = fsCss;
      if (window.__rnHideAroundNode) window.__rnHideAroundNode(v);
      var el = v;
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
    rnLog('[FULLSCREEN] top-frame video fullscreened');
    try { window.ReactNativeWebView.postMessage(JSON.stringify({type:'VIDEO_PLAYING', payload:{src: v.currentSrc || v.src || '', poster: v.poster || ''}})); } catch(_){}
    notifyChanged(true);
  }
  // Ask every iframe (with an id so nested-iframe replies can be mapped back
  // to the top-level iframe) whether it has a video to fullscreen.
  function queryIframes(allowPaused, onTimeout) {
    var iframes = document.querySelectorAll('iframe');
    rnLog('[FULLSCREEN] querying ' + iframes.length + ' iframe(s), allowPaused=' + allowPaused);
    if (iframes.length === 0) { onTimeout(); return; }
    var handled = false;
    var listener = function(e) {
      if (handled) return;
      if (!e.data || typeof e.data !== 'object' || e.data.type !== '__RN_FS_HAS_PLAYING') return;
      var id = e.data.id;
      if (typeof id !== 'number') return;
      var iframe = document.querySelectorAll('iframe')[id];
      if (!iframe) return;
      handled = true;
      window.removeEventListener('message', listener);
      // Hide every element that isn't an ancestor of the iframe.
      window.__rnFsScrollY = window.scrollY || 0;
      if (window.__rnHideAroundNode) window.__rnHideAroundNode(iframe);
      iframe.dataset.rnFullscreen = '1';
      iframe.dataset.rnOrigStyle = iframe.getAttribute('style') || '';
      iframe.style.cssText = 'position:fixed!important;top:0!important;left:0!important;width:100%!important;height:100%!important;z-index:2147483647!important;border:none!important;background:black!important;';
      if (window.__rnClearAncestorContainment) window.__rnClearAncestorContainment(iframe);
      rnLog('[FULLSCREEN] iframe[' + id + '] fullscreened');
      notifyChanged(true);
    };
    window.addEventListener('message', listener);
    for (var k = 0; k < iframes.length; k++) {
      try { iframes[k].contentWindow.postMessage({ type: '__RN_FS_QUERY', id: k, allowPaused: allowPaused }, '*'); } catch(_) {}
    }
    setTimeout(function() {
      if (!handled) {
        window.removeEventListener('message', listener);
        onTimeout();
      }
    }, 500);
  }
  try {
    if (!window.__rnPickVideo) { notifyFailed(); return; }
    if (window.__rnExitFullscreen && window.__rnExitFullscreen(false)) {
      rnLog('[FULLSCREEN] restored');
      notifyChanged(false);
      return;
    }
    var playing = window.__rnPickVideo(false);
    if (playing) { fsTopVideo(playing); return; }
    queryIframes(false, function() {
      var paused = window.__rnPickVideo(true);
      if (paused) { fsTopVideo(paused); return; }
      queryIframes(true, notifyFailed);
    });
  } catch(e) {
    rnLog('[FULLSCREEN] error: ' + e.message);
  }
})(); true;`;

function BrowserScreen() {
  // Subscribe ONLY to the narrow slices BrowserScreen itself needs. Heavy
  // state (tabs array, activeTab fields, download progress) is read inside
  // memoized child components below, so title updates and download-progress
  // ticks no longer re-render this screen.
  const isReady = useIsTabsReady();
  const activeTabId = useActiveTabId();
  const tabs = useTabList();
  const activeTab = useActiveTab();
  const {
    addTab,
    updateTab,
    pushUrl,
    replaceUrl,
    navigateHistory,
    getTabsSnapshot,
  } = useTabActions();
  const { startDownload } = useDownloadActions();
  const { requestDownload } = useAdActions();
  const {
    settings,
    pushHistory,
    setSetting,
    isReady: settingsReady,
  } = useSettings();
  const { t } = useTranslation();
  // Applies to every page: the native WebView patch
  // (patches/react-native-webview+*.patch, RNCWebViewClient) skips injecting
  // it on search-engine pages and their iframes. Deciding here from the
  // active tab's URL was stale at load start and hit every tab at once.
  const injectedJavaScript = useMemo(() => {
    let js = VIDEO_DETECTOR_JS;
    if (settings.adBlockEnabled) js = AD_BLOCKER_JS + js;
    if (settings.popupBlockEnabled) js = POPUP_BLOCKER_JS + js;
    return js;
  }, [settings.adBlockEnabled, settings.popupBlockEnabled]);
  // Read by handleLoadEnd, whose closure Browser's React.memo can freeze.
  const injectedJsRef = useRef(injectedJavaScript);
  injectedJsRef.current = injectedJavaScript;
  const previousUrl = useRef("");
  const navigation = useNavigation();

  // Per-tab WebView refs
  const webViewRefs = useRef<Record<string, WebView | null>>({});
  const webViewCanGoBackRef = useRef<Record<string, boolean>>({});
  const webViewCanGoForwardRef = useRef<Record<string, boolean>>({});

  // Used to hold a stream preview request while we wait for the current
  // playback time to come back from the browser WebView.
  const pendingPreviewVideoRef = useRef<DetectedVideo | null>(null);
  const pendingPreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  // Per-tab video detection state
  const [detectedVideosMap, setDetectedVideosMap] = useState<
    Record<string, DetectedVideo[]>
  >({});
  const [bannerDismissedMap, setBannerDismissedMap] = useState<
    Record<string, boolean>
  >({});
  const [playingVideoUrlMap, setPlayingVideoUrlMap] = useState<
    Record<string, string>
  >({});
  const [playingPosterMap, setPlayingPosterMap] = useState<
    Record<string, string>
  >({});
  const [segmentBlobMap, setSegmentBlobMap] = useState<
    Record<string, Record<string, string>>
  >({});
  // URLs already in detectedVideosMap per tab, read synchronously in
  // handleMessage so the banner is only re-shown for genuinely new videos.
  const detectedUrlsRef = useRef<Record<string, Set<string>>>({});

  // Per-tab page-load state: progress bar + custom error page.
  interface LoadState {
    loading: boolean;
    progress: number;
    error: PageError | null;
  }
  const [loadStateMap, setLoadStateMap] = useState<Record<string, LoadState>>(
    {},
  );
  // onlyWhileLoading drops stray progress events that arrive after
  // onLoadEnd, which would otherwise bring the finished bar back.
  const updateLoadState = useCallback(
    (tabId: string, partial: Partial<LoadState>, onlyWhileLoading = false) => {
      setLoadStateMap((prev) => {
        const current = prev[tabId] ?? {
          loading: false,
          progress: 0,
          error: null,
        };
        if (onlyWhileLoading && !current.loading) return prev;
        return { ...prev, [tabId]: { ...current, ...partial } };
      });
    },
    [],
  );

  const { addTitle, updateTitle, updateChapter, getTitle } = useManga();

  const { loadBgWebView, clearBgWebView } = useMangaBgWebView();

  // Manga download state
  const [mangaModalVisible, setMangaModalVisible] = useState(false);
  const [mangaModalLoading, setMangaModalLoading] = useState(false);
  const [mangaModalError, setMangaModalError] = useState<string | null>(null);
  const [mangaModalTitle, setMangaModalTitle] = useState("");
  const [mangaModalChapters, setMangaModalChapters] = useState<
    MangaChapterInfo[]
  >([]);
  const [mangaModalLastUpdated, setMangaModalLastUpdated] = useState<
    number | undefined
  >(undefined);
  const [mangaModalExistingSize, setMangaModalExistingSize] = useState<
    number | undefined
  >(undefined);
  const [mangaIndexUrl, setMangaIndexUrl] = useState("");
  const mangaDownloadActiveRef = useRef(false);
  const [mangaUnsupportedModalVisible, setMangaUnsupportedModalVisible] =
    useState(false);

  // Popup blocker state
  const [blockedPopupUrl, setBlockedPopupUrl] = useState<string | null>(null);

  // Set to true before any programmatic navigation (back/forward/address-bar) so
  // handleNavigationStateChange knows not to push the resulting URL to history again.
  const isHistoryNavRef = useRef<Record<string, boolean>>({});

  // Browser is memoized with `() => true`, so the WebView's onMessage and
  // onShouldStartLoadWithRequest closures are frozen at first mount. We read
  // the latest tabs through `getTabsSnapshot()` from the actions context so
  // callbacks stay stable without subscribing to the tab list.

  const handleShouldStartLoadWithRequest = useCallback(
    (_tabId: string) => (request: ShouldStartLoadRequest) => {
      if (!request.isTopFrame) return true;
      // Block non-web schemes that Android dispatches via Intent to other apps
      // (intent://, fb://, twitter://, etc.). Without this, sites can force-open
      // popups in Chrome / Facebook / TikTok / etc. via Android's app links.
      const url = request.url;
      if (
        !url.startsWith("http://") &&
        !url.startsWith("https://") &&
        !url.startsWith("about:") &&
        !url.startsWith("data:") &&
        !url.startsWith("blob:") &&
        !url.startsWith("file:") &&
        !url.startsWith("javascript:")
      ) {
        return false;
      }
      return true;
    },
    [],
  );

  // Native popup handler: fires when window.open() is called from ANY frame
  // (including cross-origin iframes that our injected JS can't reach). Requires
  // setSupportMultipleWindows to be true (the default). The native side intercepts
  // the URL load in a temp WebView and dispatches this event without navigating.
  const handleOpenWindow = useCallback(
    (event: { nativeEvent: { targetUrl: string } }) => {
      if (!settings.popupBlockEnabled) return;
      const url = event.nativeEvent.targetUrl;
      if (url) setBlockedPopupUrl(url);
    },
    [settings.popupBlockEnabled, setBlockedPopupUrl],
  );

  const activeDetectedVideos = detectedVideosMap[activeTabId] || [];
  const activeBannerDismissed = bannerDismissedMap[activeTabId] || false;
  const activePlayingVideoUrl = playingVideoUrlMap[activeTabId] || "";
  const activePlayingPoster = playingPosterMap[activeTabId] || "";
  const activeSegmentBlob = segmentBlobMap[activeTabId] || {};
  // Videos detected on an earlier page stay in the tab's list, so hide the
  // banner outright while the tab is on a search engine.
  const activeOnSearchEngine = isSearchEngineUrl(activeTab?.url);
  const navbarTitle =
    activeDetectedVideos[0]?.pageTitle || activeTab?.title || "Video";

  // Video preview modal state
  const [previewVideo, setPreviewVideo] = useState<DetectedVideo | null>(null);
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  // Read from load callbacks, which are memoized without this state.
  const isVideoPlayingRef = useRef(false);
  isVideoPlayingRef.current = isVideoPlaying;
  // Landscape for the in-page fullscreen video. app.json pins the app to
  // portrait; ScreenOrientation overrides that at runtime, so every exit path
  // below must unlock or the browser stays stuck sideways.
  const [isVideoLandscape, setIsVideoLandscape] = useState(false);

  // Live video state — driven by VIDEO_STATE messages while fullscreen is active
  const [liveCurrentTime, setLiveCurrentTime] = useState(0);
  const [liveDuration, setLiveDuration] = useState(0);
  const [liveIsPaused, setLiveIsPaused] = useState(false);
  const [liveIsMuted, setLiveIsMuted] = useState(false);
  const liveSeekTsRef = useRef(0);
  const liveSeekTargetRef = useRef(0);

  // For DASH/HLS streams, capture the browser's current playback position before
  // opening the preview so the modal can seek to the same spot.
  const handlePreviewVideo = useCallback(
    (video: DetectedVideo) => {
      if (video.type === "dash" || video.type === "hls") {
        pendingPreviewVideoRef.current = video;
        if (pendingPreviewTimerRef.current)
          clearTimeout(pendingPreviewTimerRef.current);
        webViewRefs.current[activeTabId]?.injectJavaScript(GET_VIDEO_TIME_JS);
        // Fallback: open with startTime=0 if no reply within 400ms
        pendingPreviewTimerRef.current = setTimeout(() => {
          if (pendingPreviewVideoRef.current === video) {
            pendingPreviewVideoRef.current = null;
            pendingPreviewTimerRef.current = null;
            setPreviewVideo(video);
          }
        }, 400);
        return;
      }

      setPreviewVideo(video);
    },
    [activeTabId],
  );

  const handleToggleFullscreen = useCallback(() => {
    webViewRefs.current[activeTabId]?.injectJavaScript(TOGGLE_FULLSCREEN_JS);
  }, [activeTabId]);

  // Each control tries the top-frame .__rn-playing video first. If none,
  // forwards the command via postMessage to the iframe that's currently
  // fullscreened (data-rn-fullscreen="1"); videoDetector inside the iframe
  // acts on its __rn-iframe-playing video (or forwards further to nested
  // iframes).
  const injectLiveTogglePlay = useCallback(() => {
    const sendTheData = `window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'VIDEO_PLAYING', payload: { src: v.src || v.currentSrc || '', poster: v.poster || '' } }));`;
    webViewRefs.current[activeTabId]?.injectJavaScript(
      `(function(){var v=document.querySelector('.__rn-playing');if(v){${sendTheData};v.paused?v.play().catch(function(){}):v.pause();return;}var f=document.querySelector('iframe[data-rn-fullscreen="1"]');if(f){try{f.contentWindow.postMessage({type:'__RN_FS_TOGGLE_PLAY'},'*');}catch(_){}}})();true;`,
    );
  }, [activeTabId]);

  const injectLiveToggleMute = useCallback(() => {
    webViewRefs.current[activeTabId]?.injectJavaScript(
      `(function(){var v=document.querySelector('.__rn-playing');if(v){v.muted=!v.muted;return;}var f=document.querySelector('iframe[data-rn-fullscreen="1"]');if(f){try{f.contentWindow.postMessage({type:'__RN_FS_TOGGLE_MUTE'},'*');}catch(_){}}})();true;`,
    );
  }, [activeTabId]);

  const injectLiveSeek = useCallback(
    (time: number) => {
      liveSeekTsRef.current = Date.now();
      liveSeekTargetRef.current = time;
      setLiveCurrentTime(time);
      webViewRefs.current[activeTabId]?.injectJavaScript(
        `(function(){var v=document.querySelector('.__rn-playing');if(v){v.currentTime=${time};return;}var f=document.querySelector('iframe[data-rn-fullscreen="1"]');if(f){try{f.contentWindow.postMessage({type:'__RN_FS_SEEK',time:${time}},'*');}catch(_){}}})();true;`,
      );
    },
    [activeTabId],
  );

  const injectLiveSkipBack = useCallback(() => {
    webViewRefs.current[activeTabId]?.injectJavaScript(
      `(function(){var v=document.querySelector('.__rn-playing');if(v){v.currentTime=Math.max(0,v.currentTime-10);return;}var f=document.querySelector('iframe[data-rn-fullscreen="1"]');if(f){try{f.contentWindow.postMessage({type:'__RN_FS_SKIP_BACK'},'*');}catch(_){}}})();true;`,
    );
  }, [activeTabId]);

  const injectLiveSkipForward = useCallback(() => {
    webViewRefs.current[activeTabId]?.injectJavaScript(
      `(function(){var v=document.querySelector('.__rn-playing');if(v){v.currentTime=Math.min(v.duration||0,v.currentTime+10);return;}var f=document.querySelector('iframe[data-rn-fullscreen="1"]');if(f){try{f.contentWindow.postMessage({type:'__RN_FS_SKIP_FORWARD'},'*');}catch(_){}}})();true;`,
    );
  }, [activeTabId]);

  // The page's own <video> element is the playback engine here, so the
  // controller is just the inject helpers above bundled into the shape
  // VideoControls expects.
  const liveController = useMemo<VideoController>(
    () => ({
      currentTime: liveCurrentTime,
      duration: liveDuration,
      isPaused: liveIsPaused,
      isMuted: liveIsMuted,
      isBuffering: false,
      togglePlay: injectLiveTogglePlay,
      toggleMute: injectLiveToggleMute,
      seek: injectLiveSeek,
      skipBack: injectLiveSkipBack,
      skipForward: injectLiveSkipForward,
    }),
    [
      liveCurrentTime,
      liveDuration,
      liveIsPaused,
      liveIsMuted,
      injectLiveTogglePlay,
      injectLiveToggleMute,
      injectLiveSeek,
      injectLiveSkipBack,
      injectLiveSkipForward,
    ],
  );

  const handleClosePreview = useCallback(() => {
    setPreviewVideo(null);
    setIsVideoPlaying(false);
    // Covers both the top-frame and the iframe fullscreen paths.
    const REMOVE_JS = `window.__rnExitFullscreen && window.__rnExitFullscreen(true); true;`;
    Object.values(webViewRefs.current).forEach((ref) =>
      ref?.injectJavaScript(REMOVE_JS),
    );
  }, []);

  // Inject a URL into the (memoized) WebView without causing a React re-render.
  const injectNavigation = useCallback((tabId: string, url: string) => {
    const esc = url.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    webViewRefs.current[tabId]?.injectJavaScript(
      `window.location.href='${esc}'; true;`,
    );
  }, []);

  const getBaseUrl = useCallback((url: string) => {
    try {
      const u = new URL(url);
      return `${u.origin}${u.pathname}`; // ignore search + hash
    } catch {
      return url;
    }
  }, []);

  const handleNavigate = useCallback(
    (url: string) => {
      isHistoryNavRef.current[activeTabId] = true;
      pushUrl(activeTabId, url);
      // setDetectedVideosMap(prev => ({ ...prev, [activeTabId]: [] }));
      setBannerDismissedMap((prev) => ({ ...prev, [activeTabId]: false }));
      injectNavigation(activeTabId, url);
    },
    [activeTabId, pushUrl, injectNavigation],
  );

  const handleGoBack = useCallback(
    (tabId: string): boolean => {
      const tab = getTabsSnapshot().find((t) => t.id === tabId);
      if (!tab || tab.historyIndex <= 0) return false;
      const prevUrl = tab.urlHistory[tab.historyIndex - 1];
      isHistoryNavRef.current[tabId] = true;
      navigateHistory(tabId, -1);
      const webView = webViewRefs.current[tabId];
      if (webView && webViewCanGoBackRef.current[tabId]) {
        webView.goBack();
      } else {
        // Restored tabs have no native WebView history, fall back to href injection.
        injectNavigation(tabId, prevUrl);
      }
      return true;
    },
    [navigateHistory, getTabsSnapshot, injectNavigation],
  );

  // Hardware back: navigate browser history first, then fall back to default
  // (which exits the app at the root). Without this, Android's back button
  // immediately closes the app even when the active tab has prior pages.
  const activeTabIdRef = useRef(activeTabId);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  // Secure DNS / proxy: re-apply whenever the network settings change (and
  // once at startup), then reload the active tab so it uses the new route.
  const networkAppliedRef = useRef(false);
  useEffect(() => {
    if (!settingsReady) return;
    const isFirst = !networkAppliedRef.current;
    networkAppliedRef.current = true;
    applyNetworkConfig({
      networkMode: settings.networkMode,
      dohProvider: settings.dohProvider,
      dohCustomUrl: settings.dohCustomUrl,
      proxyUrl: settings.proxyUrl,
    })
      .then(() => {
        if (isFirst && settings.networkMode === "off") return;
        webViewRefs.current[activeTabIdRef.current]?.reload();
      })
      .catch((e) => Alert.alert(t("networkApplyFailed"), String(e?.message ?? e)));
  }, [
    settingsReady,
    settings.networkMode,
    settings.dohProvider,
    settings.dohCustomUrl,
    settings.proxyUrl,
  ]);

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        return handleGoBack(activeTabIdRef.current);
      });
      return () => sub.remove();
    }, [handleGoBack]),
  );

  useEffect(() => {
    if (!isVideoPlaying) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      // Back leaves landscape first, and only exits fullscreen on the
      // second press — same two-step as the download player.
      if (isVideoLandscape) {
        setIsVideoLandscape(false);
        ScreenOrientation.unlockAsync();
        return true;
      }
      handleToggleFullscreen();
      return true;
    });
    return () => sub.remove();
  }, [isVideoPlaying, isVideoLandscape, handleToggleFullscreen]);

  useEffect(() => {
    if (isVideoLandscape) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
    } else {
      ScreenOrientation.unlockAsync();
    }
  }, [isVideoLandscape]);

  // Leaving fullscreen, switching tabs, or unmounting must all drop the
  // landscape lock — otherwise the browser itself is left rotated.
  useEffect(() => {
    if (!isVideoPlaying) setIsVideoLandscape(false);
  }, [isVideoPlaying]);

  useEffect(() => {
    setIsVideoLandscape(false);
  }, [activeTabId]);

  useEffect(() => {
    return () => {
      ScreenOrientation.unlockAsync();
      if (Platform.OS === "android") {
        NavigationBar.setVisibilityAsync("visible").catch(() => {});
      }
    };
  }, []);

  // Immersive fullscreen: hide the Android navigation bar while a video is
  // fullscreen (the status bar is hidden via <StatusBar hidden> below).
  useEffect(() => {
    if (Platform.OS !== "android") return;
    NavigationBar.setVisibilityAsync(isVideoPlaying ? "hidden" : "visible").catch(
      () => {},
    );
  }, [isVideoPlaying]);

  // Hide the bottom tab bar while a video is in fullscreen, restore on exit.
  // BrowserScreen is registered as a Tab.Screen, so its own navigation is
  // the bottom-tab navigation — setOptions there sets per-screen tab options.
  useEffect(() => {
    if (isVideoPlaying) {
      (navigation as any).setOptions({ tabBarStyle: { display: "none" } });
      return () => {
        (navigation as any).setOptions({ tabBarStyle: undefined });
      };
    }
  }, [isVideoPlaying, navigation]);

  const handleGoForward = useCallback(
    (tabId: string) => {
      const tab = getTabsSnapshot().find((t) => t.id === tabId);
      if (!tab || tab.historyIndex >= tab.urlHistory.length - 1) return;
      const nextUrl = tab.urlHistory[tab.historyIndex + 1];
      isHistoryNavRef.current[tabId] = true;
      navigateHistory(tabId, 1);
      const webView = webViewRefs.current[tabId];
      if (webView && webViewCanGoForwardRef.current[tabId]) {
        webView.goForward();
      } else {
        injectNavigation(tabId, nextUrl);
      }
    },
    [navigateHistory, getTabsSnapshot, injectNavigation],
  );

  const handleNavigationStateChange = useCallback(
    (tabId: string) => (navState: WebViewNavigation) => {
      if (!navState.url) return;
      webViewCanGoBackRef.current[tabId] = navState.canGoBack ?? false;
      webViewCanGoForwardRef.current[tabId] = navState.canGoForward ?? false;

      if (isHistoryNavRef.current[tabId]) {
        // Programmatic navigation (back/forward/address-bar) already updated the
        // history stack — just sync the title and clear the flag.
        isHistoryNavRef.current[tabId] = false;
        if (navState.title) updateTab(tabId, { title: navState.title });
        previousUrl.current = navState.url;
        return;
      }

      // Determine whether this navigation is a genuine page change or just a
      // query/hash/case variation of the current page. Compare bases against the
      // URL at the current history position (not the stale `previousUrl` ref)
      // and normalize case so e.g. `/mediaViewer` and `/mediaviewer` collapse.
      const tab = getTabsSnapshot().find((t) => t.id === tabId);
      const currentHistoryUrl = tab?.urlHistory[tab.historyIndex] ?? "";
      const nextBase = getBaseUrl(navState.url).toLowerCase();
      const currentBase = getBaseUrl(currentHistoryUrl).toLowerCase();

      if (nextBase === currentBase) {
        replaceUrl(tabId, navState.url, navState.title || undefined);
      } else {
        pushUrl(tabId, navState.url, navState.title || undefined);
        if (!tab?.incognito) {
          pushHistory({
            url: navState.url,
            title: navState.title || navState.url,
          });
        }
      }
      previousUrl.current = navState.url;
    },
    [updateTab, pushUrl, replaceUrl, getTabsSnapshot, getBaseUrl, pushHistory],
  );

  const handleMessage = useCallback(
    (tabId: string) => (event: { nativeEvent: { data: string } }) => {
      try {
        const message = JSON.parse(event.nativeEvent.data);

        // No video detection on search-engine pages (e.g. Bing/Google video
        // results). The injected scripts already skip these hosts; this also
        // drops messages that slip through while the tab's URL catches up.
        if (
          (message.type === "VIDEO_DETECTED" ||
            message.type === "M3U8_INFO") &&
          isSearchEngineUrl(getTabsSnapshot().find((t) => t.id === tabId)?.url)
        ) {
          return;
        }

        switch (message.type) {
          case "VIDEO_DETECTED": {
            const items: DetectedVideo[] = message.payload || [];
            const known = (detectedUrlsRef.current[tabId] ??= new Set());
            const newItems = items.filter((v) => !known.has(v.url));
            if (newItems.length === 0) break;
            for (const v of newItems) known.add(v.url);
            setDetectedVideosMap((prev) => ({
              ...prev,
              [tabId]: [...(prev[tabId] || []), ...newItems],
            }));
            setBannerDismissedMap((prev) =>
              prev[tabId] ? { ...prev, [tabId]: false } : prev,
            );
            break;
          }
          case "M3U8_INFO": {
            const item: DetectedVideo = message.payload;
            const known = (detectedUrlsRef.current[tabId] ??= new Set());
            const isNew = !known.has(item.url);
            known.add(item.url);
            setDetectedVideosMap((prev) => {
              const existing = prev[tabId] || [];
              const indexExisting = existing.findIndex(
                (v) => v.url === item.url,
              );
              if (indexExisting !== -1) {
                const next = [...existing];
                next[indexExisting] = item;
                return { ...prev, [tabId]: next };
              }
              return { ...prev, [tabId]: [...existing, item] };
            });
            // Re-parses of an already-listed playlist don't re-show the banner.
            if (isNew) {
              setBannerDismissedMap((prev) =>
                prev[tabId] ? { ...prev, [tabId]: false } : prev,
              );
            }
            break;
          }
          case "VIDEO_CURRENT_TIME": {
            const pending = pendingPreviewVideoRef.current;
            if (pending) {
              if (pendingPreviewTimerRef.current)
                clearTimeout(pendingPreviewTimerRef.current);
              pendingPreviewTimerRef.current = null;
              pendingPreviewVideoRef.current = null;
              setPreviewVideo({
                ...pending,
                startTime: message.payload?.time || 0,
              });
            }
            break;
          }
          case "VIDEO_PLAYING": {
            const src: string = message.payload?.src || "";
            const m3u8Url: string = message.payload?.m3u8Url || "";
            const matchUrl = m3u8Url || src;
            if (matchUrl) {
              setPlayingVideoUrlMap((prev) => ({ ...prev, [tabId]: matchUrl }));
              const poster: string = message.payload?.poster || "";
              setPlayingPosterMap((prev) => ({ ...prev, [tabId]: poster }));
            }
            break;
          }
          case "VIDEO_FULLSCREEN_FAILED": {
            if (Platform.OS === "android") {
              ToastAndroid.show(
                "Tidak ada video yang bisa ditampilkan layar penuh",
                ToastAndroid.SHORT,
              );
            }
            break;
          }
          case "VIDEO_FULLSCREEN_CHANGED": {
            const active = message.payload?.active === true;
            setIsVideoPlaying(active);
            if (!active) {
              setLiveCurrentTime(0);
              setLiveDuration(0);
              setLiveIsPaused(false);
              setLiveIsMuted(false);
              setBannerDismissedMap((prev) => ({ ...prev, [tabId]: false }));
            }
            break;
          }
          case "VIDEO_STATE": {
            const seekAge = Date.now() - liveSeekTsRef.current;
            if (
              seekAge < 1500 &&
              Math.abs(message.currentTime - liveSeekTargetRef.current) > 2
            ) {
              // Suppress stale currentTime that arrives before the WebView
              // has applied the seek — only update non-time fields.
              setLiveDuration(message.duration);
              setLiveIsPaused(message.paused);
              setLiveIsMuted(message.muted);
            } else {
              setLiveCurrentTime(message.currentTime);
              setLiveDuration(message.duration);
              setLiveIsPaused(message.paused);
              setLiveIsMuted(message.muted);
            }
            break;
          }
          case "DETECTOR_LOG":
            const filterLogs = ["[FULLSCREEN]"];
            const log = message.payload;
            if (
              typeof log === "string" &&
              filterLogs.some((f) => log.includes(f))
            ) {
              // console.log('[Detector]', log);
            }
            break;
          case "PAGE_INFO":
            break;
          case "MANGA_DETECTION": {
            const result = message.payload;
            if (!result.found || !result.indexUrl) {
              Alert.alert(
                "Not a manga page",
                "No manga was detected on this page.",
              );
              return;
            }
            setMangaIndexUrl(result.indexUrl);
            setMangaModalTitle(result.mangaTitle || "Manga");
            setMangaModalLoading(true);
            setMangaModalError(null);
            setMangaModalChapters([]);
            setMangaModalLastUpdated(undefined);
            setMangaModalExistingSize(undefined);
            setMangaModalVisible(true);

            loadBgWebView(
              result.chapterPageUrl || result.indexUrl,
              MANGA_CHAPTER_LIST_EXTRACTOR_JS,
            )
              .then((chapters: MangaChapterInfo[]) => {
                setMangaModalChapters(chapters);
                setMangaModalLastUpdated(Date.now());
                const safeName = sanitizeMangaName(
                  result.mangaTitle || "Manga",
                );
                const existing = getTitle(
                  safeName.toLowerCase().replace(/\s+/g, "-"),
                );
                setMangaModalExistingSize(
                  existing
                    ? existing.chapters.reduce(
                        (s, ch) => s + (ch.sizeBytes || 0),
                        0,
                      )
                    : undefined,
                );
              })
              .catch((err: any) => {
                setMangaModalError(
                  err?.message || "Failed to fetch chapter list",
                );
              })
              .finally(() => {
                setMangaModalLoading(false);
                clearBgWebView();
              });
            return;
          }
          case "M4S_BLOB_MATCH": {
            setSegmentBlobMap((prev) => {
              const { m4sUrl, blobUrl } = message.payload;
              const existing = prev[tabId] || {};
              if (existing[blobUrl] === m4sUrl) return prev;
              return { ...prev, [tabId]: { ...existing, [blobUrl]: m4sUrl } };
            });
            // console.log("message.payload", message.payload)
            break;
          }
          case "POPUP_BLOCKED": {
            const url: string = message.payload?.url;
            if (url) setBlockedPopupUrl(url);
            break;
          }
        }
      } catch (err) {
        // Ignore non-JSON messages from websites
      }
    },
    [
      setBlockedPopupUrl,
      loadBgWebView,
      clearBgWebView,
      getTitle,
      getTabsSnapshot,
    ],
  );

  // Stable ref wrappers — Browser is memoized so its onMessage / onShouldStartLoad
  // props are frozen at mount. Reading through a ref ensures the latest handler
  // body is always invoked even when Browser doesn't re-render (e.g. hot-reload).
  const handleMessageRef = useRef(handleMessage);
  handleMessageRef.current = handleMessage;
  const stableHandleMessage = useCallback(
    (tabId: string) => (event: { nativeEvent: { data: string } }) =>
      handleMessageRef.current(tabId)(event),
    [],
  );

  const handleShouldStartLoadRef = useRef(handleShouldStartLoadWithRequest);
  handleShouldStartLoadRef.current = handleShouldStartLoadWithRequest;
  const stableHandleShouldStartLoad = useCallback(
    (tabId: string) => (request: ShouldStartLoadRequest) =>
      handleShouldStartLoadRef.current(tabId)(request),
    [],
  );

  const handleDownloadWithVariant = useCallback(
    (video: DetectedVideo, variant?: HlsVariant) => {
      requestDownload(() => {
        startDownload(video, variant);
        Alert.alert(
          "Download Started",
          "Check the Downloads tab for progress.",
        );
      });
    },
    [startDownload, requestDownload],
  );

  const handleDownload = useCallback(
    (video: DetectedVideo) => {
      if (video.type === "blob") {
        Alert.alert(
          "Blob URL",
          "This video uses a blob URL and cannot be downloaded directly. It may be DRM-protected or streamed.",
        );
        return;
      }
      if (video.type === "dash") {
        Alert.alert(
          "DASH Stream",
          "DASH streams cannot be downloaded directly. Use Preview to watch it.",
        );
        return;
      }
      startDownload(video);
      Alert.alert("Download Started", "Check the Downloads tab for progress.");
    },
    [startDownload],
  );

  // const handleLoadStart = useCallback((tabId: string) => () => {
  //   setDetectedVideosMap(prev => {
  //     const existing = prev[tabId];
  //     // Avoid re-renders when there's nothing to clear.
  //     if (!existing || existing.length === 0) return prev;
  //     return { ...prev, [tabId]: [] };
  //   });
  //   setBannerDismissedMap(prev => {
  //     if (prev[tabId] === false || prev[tabId] === undefined) return prev;
  //     return { ...prev, [tabId]: false };
  //   });
  // }, []);

  // Reset all per-tab video detection state for a tab. Called on refresh so the
  // banner/fullscreen/segment data doesn't leak across a page reload.
  const resetTabVideoState = useCallback((tabId: string) => {
    delete detectedUrlsRef.current[tabId];
    setDetectedVideosMap((prev) => {
      if (!prev[tabId]) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setBannerDismissedMap((prev) => {
      if (prev[tabId] === undefined) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setPlayingVideoUrlMap((prev) => {
      if (prev[tabId] === undefined) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setPlayingPosterMap((prev) => {
      if (prev[tabId] === undefined) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setSegmentBlobMap((prev) => {
      if (prev[tabId] === undefined) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
  }, []);

  // Stable wrappers so memoized children don't invalidate on every render.
  const handleGoBackActive = useCallback(() => {
    handleGoBack(activeTabId);
  }, [handleGoBack, activeTabId]);
  const handleGoForwardActive = useCallback(() => {
    handleGoForward(activeTabId);
  }, [handleGoForward, activeTabId]);
  const handleReloadActive = useCallback(() => {
    resetTabVideoState(activeTabId);
    webViewRefs.current[activeTabId]?.reload();
  }, [activeTabId, resetTabVideoState]);
  const handleRetryActive = useCallback(() => {
    resetTabVideoState(activeTabId);
    updateLoadState(activeTabId, {
      loading: true,
      progress: 0.05,
      error: null,
    });
    webViewRefs.current[activeTabId]?.reload();
  }, [activeTabId, updateLoadState, resetTabVideoState]);

  // Drops videos detected on the previous page when the tab moves to a new
  // page (origin + path). Otherwise the banner's playing-video filter sees
  // several HLS entries from different pages, matches none of them once a
  // video starts, and hides itself until a refresh. Android also fires
  // onLoadStart for SPA pushState/replaceState, so query/hash-only changes
  // (e.g. a ?t= update during playback) are ignored. Videos detected just
  // before the URL changed are kept: SPAs often fetch the playlist first.
  const lastPageBaseRef = useRef<Record<string, string>>({});
  const pruneVideosOnPageChange = useCallback(
    (tabId: string, url: string | undefined) => {
      if (!url) return;
      const base = getBaseUrl(url).toLowerCase();
      const prevBase = lastPageBaseRef.current[tabId];
      lastPageBaseRef.current[tabId] = base;
      if (prevBase === undefined || prevBase === base) return;
      const cutoff = Date.now() - 2000;
      setDetectedVideosMap((prev) => {
        const existing = prev[tabId];
        if (!existing || existing.length === 0) return prev;
        const kept = existing.filter((v) => (v.timestamp ?? 0) >= cutoff);
        if (kept.length === existing.length) return prev;
        detectedUrlsRef.current[tabId] = new Set(kept.map((v) => v.url));
        return { ...prev, [tabId]: kept };
      });
      setBannerDismissedMap((prev) =>
        prev[tabId] ? { ...prev, [tabId]: false } : prev,
      );
    },
    [getBaseUrl],
  );

  const handleLoadStart = useCallback(
    (tabId: string) => (event: { nativeEvent: { url: string } }) => {
      updateLoadState(tabId, { loading: true, progress: 0.05, error: null });
      pruneVideosOnPageChange(tabId, event?.nativeEvent?.url);
    },
    [updateLoadState, pruneVideosOnPageChange],
  );
  const handleLoadProgress = useCallback(
    (tabId: string) => (progress: number) => {
      updateLoadState(tabId, { loading: progress < 1, progress }, true);
    },
    [updateLoadState],
  );
  const handleLoadEnd = useCallback(
    (tabId: string) => (event: { nativeEvent: { url: string } }) => {
      updateLoadState(tabId, { loading: false, progress: 1 });
      if (tabId === activeTabIdRef.current && isVideoPlayingRef.current) {
        webViewRefs.current[tabId]?.injectJavaScript(FULLSCREEN_GONE_CHECK_JS);
      }
      // The native onPageStarted injection can land in the outgoing document
      // (or be dropped) on cross-page navigation, leaving the new page without
      // the detector until a refresh. Re-inject once the page has committed;
      // each script's __*_INSTALLED__ guard makes this a no-op when it did run.
      if (!isSearchEngineUrl(event?.nativeEvent?.url)) {
        webViewRefs.current[tabId]?.injectJavaScript(injectedJsRef.current);
      }
    },
    [updateLoadState],
  );
  const handleLoadError = useCallback(
    (tabId: string) => (event: WebViewErrorEvent) => {
      const { url, description, code } = event.nativeEvent;
      // Ignore user-cancelled loads (e.g. a new navigation supersedes the previous one).
      if (code === -999 || code === -1) return;
      updateLoadState(tabId, {
        loading: false,
        progress: 0,
        error: { kind: "network", url, code, description },
      });
    },
    [updateLoadState],
  );
  const handleHttpError = useCallback(
    (tabId: string) => (event: WebViewHttpErrorEvent) => {
      const { url, statusCode, description } = event.nativeEvent;
      if (statusCode < 400) return;
      // Ignore sub-resource errors (ads, images, etc.) — only fail on the main
      // frame URL so a loaded page isn't marked errored by a background request.
      const tab = getTabsSnapshot().find((t) => t.id === tabId);
      if (tab && url !== tab.url && url !== tab.lastVisitedUrl) return;
      updateLoadState(tabId, {
        loading: false,
        progress: 0,
        error: { kind: "http", url, code: statusCode, description },
      });
    },
    [updateLoadState, getTabsSnapshot],
  );

  const setWebViewRef = useCallback((tabId: string, ref: WebView | null) => {
    webViewRefs.current[tabId] = ref;
  }, []);

  const handleMangaMenuAction = useCallback(() => {
    const currentUrl = activeTab?.url || "";
    try {
      const domain = new URL(currentUrl).hostname;
      if (!SUPPORTED_MANGA_DOMAINS.includes(domain)) {
        setMangaUnsupportedModalVisible(true);
        return;
      }
    } catch {
      setMangaUnsupportedModalVisible(true);
      return;
    }
    webViewRefs.current[activeTabId]?.injectJavaScript(MANGA_INDEX_DETECTOR_JS);
  }, [activeTabId, activeTab?.url]);

  const handleMangaDownloadConfirm = useCallback(
    async (selectedChapters: MangaChapterInfo[], confirmedTitle: string) => {
      setMangaModalVisible(false);
      mangaDownloadActiveRef.current = true;

      const safeTitleName = sanitizeMangaName(confirmedTitle);
      const mangaId = safeTitleName.toLowerCase().replace(/\s+/g, "-");

      const chapters = selectedChapters.map((ch) => ({
        id: `${mangaId}-chapter-${ch.chapterNumber}`,
        mangaId,
        chapterNumber: ch.chapterNumber,
        title: ch.title,
        url: ch.url,
        status: "queued" as const,
        progress: 0,
        imageCount: 0,
        downloadedImages: 0,
        folderPath: chapterFolderPath(safeTitleName, ch.chapterNumber),
        readProgress: 0,
      }));

      const existing = getTitle(mangaId);
      if (!existing) {
        addTitle({
          id: mangaId,
          title: confirmedTitle,
          coverImagePath: "",
          sourceUrl: mangaIndexUrl,
          chapters,
          createdAt: Date.now(),
        });
      } else {
        const newChapters = chapters.filter(
          (ch) => !existing.chapters.find((ec) => ec.id === ch.id),
        );
        if (newChapters.length > 0) {
          updateTitle(mangaId, {
            chapters: [...existing.chapters, ...newChapters],
          });
        }
      }

      let coverSaved = !!getTitle(mangaId)?.coverImagePath;
      for (const ch of chapters) {
        if (!mangaDownloadActiveRef.current) break;

        updateChapter(mangaId, ch.id, { status: "downloading", progress: 0 });

        try {
          const imageUrls: string[] = await loadBgWebView(
            ch.url,
            MANGA_PAGE_IMAGES_EXTRACTOR_JS,
          );

          if (imageUrls.length === 0) {
            updateChapter(mangaId, ch.id, { status: "failed" });
            continue;
          }

          const filePaths = await downloadChapterImages(
            ch.folderPath,
            imageUrls,
            undefined,
            (done, total) => {
              updateChapter(mangaId, ch.id, {
                progress: Math.round((done / total) * 100),
                downloadedImages: done,
                imageCount: total,
              });
            },
          );

          const sizeBytes = await getChapterSizeBytes(ch.folderPath);
          updateChapter(mangaId, ch.id, {
            status: "completed",
            progress: 100,
            imageCount: filePaths.length,
            downloadedImages: filePaths.length,
            downloadedAt: Date.now(),
            sizeBytes,
          });

          if (!coverSaved && filePaths.length > 0) {
            const coverPath = await saveCoverImage(
              mangaTitleFolderPath(safeTitleName),
              filePaths[0],
            );
            updateTitle(mangaId, { coverImagePath: coverPath });
            coverSaved = true;
          }
        } catch (e) {
          console.log("e", e);
          updateChapter(mangaId, ch.id, { status: "failed" });
        }
      }

      mangaDownloadActiveRef.current = false;
      clearBgWebView();
    },
    [
      mangaIndexUrl,
      addTitle,
      updateTitle,
      updateChapter,
      getTitle,
      loadBgWebView,
      clearBgWebView,
    ],
  );

  const handleRetryChapterDownload = useCallback(
    async (mangaId: string, chapterId: string, chapterUrl: string) => {
      const manga = getTitle(mangaId);
      const chapter = manga?.chapters.find((c) => c.id === chapterId);
      if (!manga || !chapter) return;
      updateChapter(mangaId, chapterId, { status: "downloading", progress: 0 });
      try {
        const imageUrls: string[] = await loadBgWebView(
          chapterUrl,
          MANGA_PAGE_IMAGES_EXTRACTOR_JS,
        );
        if (imageUrls.length === 0) {
          updateChapter(mangaId, chapterId, { status: "failed" });
          return;
        }

        const filePaths = await downloadChapterImages(
          chapter.folderPath,
          imageUrls,
          undefined,
          (done, total) =>
            updateChapter(mangaId, chapterId, {
              progress: Math.round((done / total) * 100),
              downloadedImages: done,
              imageCount: total,
            }),
        );

        const sizeBytes = await getChapterSizeBytes(chapter.folderPath);
        updateChapter(mangaId, chapterId, {
          status: "completed",
          progress: 100,
          imageCount: filePaths.length,
          downloadedImages: filePaths.length,
          downloadedAt: Date.now(),
          sizeBytes,
        });

        // Folder comes from recorded paths, not the (possibly renamed) title
        const mangaFolder = mangaFolderOf(manga);
        if (!manga.coverImagePath && mangaFolder && filePaths.length > 0) {
          const coverPath = await saveCoverImage(mangaFolder, filePaths[0]);
          updateTitle(mangaId, { coverImagePath: coverPath });
        }
      } catch (e) {
        console.log("e", e);
        updateChapter(mangaId, chapterId, { status: "failed", progress: 0 });
      } finally {
        clearBgWebView();
      }
    },
    [getTitle, updateChapter, updateTitle, loadBgWebView, clearBgWebView],
  );

  const retryQueueRef = useRef<
    Array<{ mangaId: string; chapterId: string; chapterUrl: string }>
  >([]);
  const isRetryingRef = useRef(false);

  const processRetryQueue = useCallback(async () => {
    if (isRetryingRef.current) return;
    isRetryingRef.current = true;
    while (retryQueueRef.current.length > 0) {
      const next = retryQueueRef.current.shift()!;
      await handleRetryChapterDownload(
        next.mangaId,
        next.chapterId,
        next.chapterUrl,
      );
    }
    isRetryingRef.current = false;
  }, [handleRetryChapterDownload]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(
      "MANGA_RETRY_CHAPTER",
      (data) => {
        updateChapter(data.mangaId, data.chapterId, {
          status: "queued",
          progress: 0,
        });
        retryQueueRef.current.push(data);
        processRetryQueue();
      },
    );
    return () => sub.remove();
  }, [processRetryQueue, updateChapter]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(
      "MANGA_REDOWNLOAD_CHAPTER",
      async (data) => {
        const manga = getTitle(data.mangaId);
        const chapter = manga?.chapters.find((c) => c.id === data.chapterId);
        if (chapter?.folderPath) {
          await FileSystem.deleteAsync(chapter.folderPath, {
            idempotent: true,
          }).catch(() => {});
        }
        updateChapter(data.mangaId, data.chapterId, {
          status: "queued",
          progress: 0,
          downloadedImages: 0,
          imageCount: 0,
          sizeBytes: 0,
          downloadedAt: undefined,
        });
        retryQueueRef.current.push(data);
        processRetryQueue();
      },
    );
    return () => sub.remove();
  }, [processRetryQueue, updateChapter, getTitle]);

  // Clean up local refs/state when tabs are removed from the store.
  useEffect(() => {
    const tabIds = new Set(tabs.map((t) => t.id));
    for (const id of Object.keys(webViewRefs.current)) {
      if (!tabIds.has(id)) {
        delete webViewRefs.current[id];
        delete isHistoryNavRef.current[id];
        delete webViewCanGoBackRef.current[id];
        delete webViewCanGoForwardRef.current[id];
        delete detectedUrlsRef.current[id];
        delete lastPageBaseRef.current[id];
        setDetectedVideosMap((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setBannerDismissedMap((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setLoadStateMap((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, [tabs]);

  const c = useThemeColors();
  const insets = useSafeAreaInsets();
  const barStyle =
    c.background === "#000000" || c.background === "#1C1C1E"
      ? "light-content"
      : "dark-content";

  if (!isReady) {
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: c.background, paddingTop: insets.top },
        ]}
      >
        <StatusBar barStyle={barStyle} backgroundColor={c.addressBar} />
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#4ECDC4" />
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: c.background,
          paddingTop: isVideoPlaying ? 0 : insets.top,
          marginBottom: isVideoPlaying ? 0 : -15,
        },
      ]}
    >
      <StatusBar
        hidden={isVideoPlaying}
        barStyle={barStyle}
        backgroundColor={c.addressBar}
      />

      {!isVideoPlaying && (
        <AddressBarContainer
          onNavigate={handleNavigate}
          onGoBack={handleGoBackActive}
          onGoForward={handleGoForwardActive}
          onReload={handleReloadActive}
          onMenuAction={(action) => {
            if (action === "downloadManga") handleMangaMenuAction();
          }}
        />
      )}

      <View style={styles.webviewArea}>
        {tabs.find((t) => t.id === activeTabId)?.url === "about:home" && (
          <HomePage onNavigate={handleNavigate} />
        )}

        <WebViewList
          setWebViewRef={setWebViewRef}
          handleMessage={stableHandleMessage}
          handleNavigationStateChange={handleNavigationStateChange}
          handleShouldStartLoadWithRequest={stableHandleShouldStartLoad}
          handleLoadStart={handleLoadStart}
          handleLoadProgress={handleLoadProgress}
          handleLoadEnd={handleLoadEnd}
          handleLoadError={handleLoadError}
          handleHttpError={handleHttpError}
          handleOpenWindow={handleOpenWindow}
          injectedJavaScript={injectedJavaScript}
        />

        {(() => {
          const ls = loadStateMap[activeTabId];
          if (!ls?.loading || ls.progress >= 1) return null;
          return (
            <View pointerEvents="none" style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${Math.max(2, ls.progress * 100)}%` },
                ]}
              />
            </View>
          );
        })()}

        {loadStateMap[activeTabId]?.error && (
          <PageErrorView
            error={loadStateMap[activeTabId]!.error!}
            onRetry={handleRetryActive}
            onGoBack={handleGoBackActive}
            canGoBack={
              (tabs.find((t) => t.id === activeTabId)?.historyIndex ?? 0) > 0
            }
          />
        )}

        <VideoDetectedBanner
          visible={
            !isVideoPlaying && !activeBannerDismissed && !activeOnSearchEngine
          }
          videos={activeDetectedVideos}
          playingUrl={activePlayingVideoUrl}
          playingPoster={activePlayingPoster}
          segmentBlob={activeSegmentBlob}
          position={settings.videoBannerPosition}
          onPreview={handlePreviewVideo}
          onDownload={handleDownloadWithVariant}
          onDismiss={() =>
            setBannerDismissedMap((prev) => ({ ...prev, [activeTabId]: true }))
          }
          onToggleFullscreen={handleToggleFullscreen}
          onChangePosition={(position) =>
            setSetting("videoBannerPosition", position)
          }
        />

        {isVideoPlaying && (
          <VideoControls
            controller={liveController}
            headerTitle={navbarTitle}
            onClose={handleToggleFullscreen}
            isLandscape={isVideoLandscape}
            onToggleOrientation={() => setIsVideoLandscape((l) => !l)}
            playingUrl={activePlayingVideoUrl}
            playingPoster={activePlayingPoster}
            segmentBlob={activeSegmentBlob}
            videos={activeDetectedVideos}
            onDownloadVariant={handleDownloadWithVariant}
          />
        )}
      </View>

      {blockedPopupUrl && (
        <PopupBlockedBanner
          url={blockedPopupUrl}
          onAllow={() => {
            const url = blockedPopupUrl;
            setBlockedPopupUrl(null);
            addTab(url);
          }}
          onDismiss={() => setBlockedPopupUrl(null)}
        />
      )}

      <MediaPlayerModal
        source={previewVideo ? { kind: "remote", video: previewVideo } : null}
        onDownload={() => {
          if (!previewVideo) return;
          handleDownload(previewVideo);
          handleClosePreview();
        }}
        onClose={handleClosePreview}
      />

      <MangaDownloadModal
        visible={mangaModalVisible}
        loading={mangaModalLoading}
        error={mangaModalError}
        mangaTitle={mangaModalTitle}
        chapters={mangaModalChapters}
        onConfirm={handleMangaDownloadConfirm}
        onCancel={() => {
          setMangaModalVisible(false);
          clearBgWebView();
        }}
        onRetry={() => {
          setMangaModalError(null);
          setMangaModalLoading(true);
          loadBgWebView(mangaIndexUrl, MANGA_CHAPTER_LIST_EXTRACTOR_JS)
            .then((chapters: MangaChapterInfo[]) =>
              setMangaModalChapters(chapters),
            )
            .catch((err: any) =>
              setMangaModalError(
                err?.message || "Failed to fetch chapter list",
              ),
            )
            .finally(() => {
              setMangaModalLoading(false);
              clearBgWebView();
            });
        }}
      />

      {/* Unsupported manga site modal */}
      <Modal
        visible={mangaUnsupportedModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setMangaUnsupportedModalVisible(false)}
      >
        <View style={styles.unsupportedOverlay}>
          <View style={styles.unsupportedBox}>
            <Text style={styles.unsupportedTitle}>Unsupported Website</Text>
            <Text style={styles.unsupportedDesc}>
              Manga download is not supported on this site.{"\n"}Tap a supported
              site below to navigate there:
            </Text>
            <ScrollView style={styles.unsupportedList}>
              {SUPPORTED_MANGA_DOMAINS.filter((d) => d.startsWith("www.")).map(
                (domain) => (
                  <TouchableOpacity
                    key={domain}
                    style={styles.unsupportedItem}
                    onPress={() => {
                      setMangaUnsupportedModalVisible(false);
                      handleNavigate(`https://${domain}`);
                    }}
                  >
                    <Text style={styles.unsupportedLink}>{domain}</Text>
                  </TouchableOpacity>
                ),
              )}
            </ScrollView>
            <TouchableOpacity
              style={styles.unsupportedCloseBtn}
              onPress={() => setMangaUnsupportedModalVisible(false)}
            >
              <Text style={styles.unsupportedCloseText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FFF",
  },
  webviewArea: {
    flex: 1,
  },
  progressTrack: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: "transparent",
    zIndex: 10,
  },
  progressFill: {
    height: "100%",
    backgroundColor: "#4ECDC4",
  },
  webviewContainer: {
    ...StyleSheet.absoluteFillObject,
  },
  webviewWrapper: {
    ...StyleSheet.absoluteFillObject,
  },
  hiddenTab: {
    opacity: 0,
    zIndex: -1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  unsupportedOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    alignItems: "center",
    justifyContent: "center",
  },
  unsupportedBox: {
    width: "85%",
    maxHeight: "60%",
    backgroundColor: "#1e293b",
    borderRadius: 14,
    padding: 20,
    gap: 12,
  },
  unsupportedTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: "#fff",
    textAlign: "center",
  },
  unsupportedDesc: {
    fontSize: 13,
    color: "#94a3b8",
    textAlign: "center",
    lineHeight: 19,
  },
  unsupportedList: { maxHeight: 200 },
  unsupportedItem: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: "#334155",
    marginBottom: 8,
  },
  unsupportedLink: { fontSize: 14, color: "#60a5fa", fontWeight: "600" },
  unsupportedCloseBtn: {
    alignSelf: "center",
    paddingVertical: 10,
    paddingHorizontal: 24,
    borderRadius: 8,
    backgroundColor: "#475569",
    marginTop: 4,
  },
  unsupportedCloseText: { fontSize: 14, color: "#fff", fontWeight: "600" },
});

// ----------------------------------------------------------------------------
// Child containers — each subscribes only to the state slice it actually needs
// so title updates / tab-list mutations don't re-render the parent BrowserScreen.
// ----------------------------------------------------------------------------

interface AddressBarContainerProps {
  onNavigate: (url: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onMenuAction?: (action: "downloadManga") => void;
}

function AddressBarContainerInner({
  onNavigate,
  onGoBack,
  onGoForward,
  onReload,
  onMenuAction,
}: AddressBarContainerProps) {
  const activeTab = useActiveTab();
  const { bookmarks, addBookmark, removeBookmark } = useSettings();

  const currentBookmark = bookmarks.find((b) => b.url === activeTab.url);

  const handleToggleBookmark = useCallback(() => {
    if (currentBookmark) {
      removeBookmark(currentBookmark.id);
    } else {
      addBookmark({
        title: activeTab.title || activeTab.url,
        url: activeTab.url,
      });
    }
  }, [currentBookmark, activeTab, addBookmark, removeBookmark]);

  const showBookmark = activeTab.url !== "about:home";

  return (
    <AddressBar
      initialUrl={activeTab.url}
      onNavigate={onNavigate}
      onGoBack={onGoBack}
      onGoForward={onGoForward}
      onReload={onReload}
      canGoBack={activeTab.historyIndex > 0}
      canGoForward={activeTab.historyIndex < activeTab.urlHistory.length - 1}
      loading={false}
      isBookmarked={!!currentBookmark}
      onToggleBookmark={showBookmark ? handleToggleBookmark : undefined}
      onMenuAction={onMenuAction}
    />
  );
}
const AddressBarContainer = React.memo(AddressBarContainerInner);

interface WebViewListProps {
  setWebViewRef: (tabId: string, ref: WebView | null) => void;
  handleMessage: (
    tabId: string,
  ) => (event: { nativeEvent: { data: string } }) => void;
  handleNavigationStateChange: (
    tabId: string,
  ) => (navState: WebViewNavigation) => void;
  handleShouldStartLoadWithRequest: (
    tabId: string,
  ) => (request: ShouldStartLoadRequest) => boolean;
  handleLoadStart: (
    tabId: string,
  ) => (event: { nativeEvent: { url: string } }) => void;
  handleLoadProgress: (tabId: string) => (progress: number) => void;
  handleLoadEnd: (
    tabId: string,
  ) => (event: { nativeEvent: { url: string } }) => void;
  handleLoadError: (tabId: string) => (event: WebViewErrorEvent) => void;
  handleHttpError: (tabId: string) => (event: WebViewHttpErrorEvent) => void;
  handleOpenWindow: (event: { nativeEvent: { targetUrl: string } }) => void;
  injectedJavaScript: string;
}

function WebViewListInner({
  setWebViewRef,
  handleMessage,
  handleNavigationStateChange,
  handleShouldStartLoadWithRequest,
  handleLoadStart,
  handleLoadProgress,
  handleLoadEnd,
  handleLoadError,
  handleHttpError,
  handleOpenWindow,
  injectedJavaScript,
}: WebViewListProps) {
  const tabs = useTabList();
  const activeTabId = useActiveTabId();
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // Tabs whose WebView has been mounted at least once. Starts with just the
  // active tab so background tabs are not loaded on startup.
  const [mountedTabIds, setMountedTabIds] = useState<Set<string>>(
    () => new Set(activeTabId ? [activeTabId] : []),
  );

  useEffect(() => {
    if (!activeTabId) return;
    setMountedTabIds((prev) => {
      if (prev.has(activeTabId)) return prev;
      const next = new Set(prev);
      next.add(activeTabId);
      return next;
    });
  }, [activeTabId]);

  // True once cookies have been saved + cleared and incognito WebViews can mount.
  const [incognitoReady, setIncognitoReady] = useState(false);
  // True while regular tabs must stay unmounted (cookies cleared globally for incognito).
  // Without this, switching to a regular tab during an incognito session would show
  // the page running with no cookies — i.e. logged-out, even though session cookies
  // were saved and will be restored when incognito closes.
  const [regularTabsHidden, setRegularTabsHidden] = useState(false);
  // Saved cookies: { origin → [ {name, value} ] }
  // Only name+value are stored — the library uses the origin's host as domain,
  // avoiding null-domain issues that cause silent set() failures on Android.
  const savedCookiesRef = useRef<Record<
    string,
    Array<{ name: string; value: string }>
  > | null>(null);

  const incognitoCount = tabs.filter((t) => t.incognito && !t.hidden).length;

  useEffect(() => {
    const hasIncognito = incognitoCount > 0;
    const hadIncognito = savedCookiesRef.current !== null;

    if (hasIncognito && !hadIncognito) {
      // Collect every unique origin visited by regular tabs so we can snapshot
      // their cookies. getAll() is iOS-only; on Android we fetch per-origin.
      const origins = new Set<string>();
      tabsRef.current.forEach((tab) => {
        if (!tab.incognito) {
          (tab.urlHistory ?? [tab.url]).forEach((u) => {
            try {
              const { origin } = new URL(u);
              if (origin && origin !== "null") origins.add(origin);
            } catch {}
          });
        }
      });

      const originList = [...origins];
      // console.log('[Incognito] >>> SAVE START — scanning origins:', originList);
      // allSettled so one failing origin doesn't abort the whole save.
      Promise.allSettled(originList.map((o) => CookieManager.get(o, false)))
        .then((results) => {
          const saved: Record<
            string,
            Array<{ name: string; value: string }>
          > = {};
          results.forEach((r, i) => {
            if (r.status === "fulfilled") {
              const cookieNames = Object.keys(r.value);
              // console.log('[Incognito] get(', originList[i], ') →', cookieNames.length, 'cookies:', cookieNames);
              const pairs = Object.values(r.value)
                .filter((c) => c.name && c.value)
                .map((c) => ({ name: c.name, value: c.value }));
              if (pairs.length > 0) saved[originList[i]] = pairs;
            } else {
              console.warn(
                "[Incognito] get(",
                originList[i],
                ") REJECTED:",
                r.reason,
              );
            }
          });
          const total = Object.values(saved).reduce((s, c) => s + c.length, 0);
          if (total === 0 && originList.length > 0) {
            // console.warn('[Incognito] !!! 0 cookies captured. The native patch is not in the build. Run: npx expo run:android');
          } else {
            // console.log('[Incognito] SAVED', total, 'cookies across', Object.keys(saved).length, 'origins');
          }
          savedCookiesRef.current = saved;
          return CookieManager.clearAll(false);
        })
        .then(() => {
          // console.log('[Incognito] clearAll done — incognito WebView can mount, regular tabs hidden');
          setIncognitoReady(true);
          setRegularTabsHidden(true);
        })
        .catch((e: unknown) => {
          // console.warn('[Incognito] save pipeline failed:', e);
          savedCookiesRef.current = {};
          setIncognitoReady(true);
          setRegularTabsHidden(true);
        });
    } else if (!hasIncognito && hadIncognito) {
      // Last incognito tab closed: restore regular cookies directly.
      // We use setFromResponse (raw Set-Cookie string) instead of set() because
      // set() unconditionally adds a Domain attribute, and Chromium rejects
      // __Host- prefixed cookies that carry a Domain. Building the Set-Cookie
      // header ourselves lets us omit Domain (making cookies host-only) and
      // include Secure for __Host-/__Secure- prefixes — both required by spec.
      setIncognitoReady(false);
      const saved = savedCookiesRef.current!;
      savedCookiesRef.current = null;
      const totalToRestore = Object.values(saved).reduce(
        (s, c) => s + c.length,
        0,
      );
      // console.log('[Incognito] >>> RESTORE START —', totalToRestore, 'cookies across', Object.keys(saved).length, 'origins');
      const buildSetCookie = (
        origin: string,
        name: string,
        value: string,
      ): string => {
        const parts = [`${name}=${value}`, "Path=/"];
        if (origin.startsWith("https://")) parts.push("Secure");
        return parts.join("; ");
      };
      Promise.all(
        Object.entries(saved).flatMap(([origin, cookies]) =>
          cookies.map((cookie) =>
            CookieManager.setFromResponse(
              origin,
              buildSetCookie(origin, cookie.name, cookie.value),
            )
              .then((success) => {
                // if (!success) console.warn('[Incognito] REJECTED', cookie.name, 'on', origin);
                return success;
              })
              .catch((e: unknown) => {
                // console.warn('[Incognito] failed to restore', cookie.name, 'on', origin, e);
                return false;
              }),
          ),
        ),
      )
        .then((results) => {
          const ok = results.filter((r) => r === true).length;
          // console.log('[Incognito] RESTORE done —', ok, '/', results.length, 'cookies accepted');
          return CookieManager.flush();
        })
        .then(() => {
          // console.log('[Incognito] flush done — regular tabs can remount');
          setRegularTabsHidden(false);
        })
        .catch((e: unknown) => {
          // console.warn('[Incognito] restore pipeline failed:', e);
          setRegularTabsHidden(false);
        });
    }
  }, [incognitoCount]);

  return (
    <View style={styles.webviewContainer}>
      {tabs
        .filter((tab) => {
          if (tab.url === "about:home") return false;
          // Defer mounting until the tab is first activated.
          if (!mountedTabIds.has(tab.id)) return false;
          // Incognito tab: only mount once cookies have been saved + cleared.
          if (tab.incognito) return incognitoReady;
          // Regular tab: keep unmounted while the global cookie jar is wiped
          // for an incognito session, otherwise the WebView would run with no
          // cookies and show a logged-out state.
          return !regularTabsHidden;
        })
        .map((tab) => (
          <View
            key={tab.id}
            style={[
              styles.webviewWrapper,
              tab.id !== activeTabId && styles.hiddenTab,
            ]}
            pointerEvents={tab.id === activeTabId ? "auto" : "none"}
          >
            <Browser
              webViewRef={(ref: WebView | null) => setWebViewRef(tab.id, ref)}
              currentUrl={tab.url}
              handleMessage={handleMessage(tab.id)}
              handleNavigationStateChange={handleNavigationStateChange(tab.id)}
              handleShouldStartLoadWithRequest={handleShouldStartLoadWithRequest(
                tab.id,
              )}
              onLoadStart={handleLoadStart(tab.id)}
              onLoadProgress={handleLoadProgress(tab.id)}
              onLoadEnd={handleLoadEnd(tab.id)}
              onLoadError={handleLoadError(tab.id)}
              onHttpError={handleHttpError(tab.id)}
              onOpenWindow={handleOpenWindow}
              injectedJavaScript={injectedJavaScript}
            />
          </View>
        ))}
    </View>
  );
}
const WebViewList = React.memo(WebViewListInner);

export default withErrorBoundary(BrowserScreen);
