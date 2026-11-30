/** biome-ignore-all lint/correctness/useExhaustiveDependencies: <explanation> */
/** biome-ignore-all lint/suspicious/noArrayIndexKey: <explanation> */
import React, { useEffect } from "react";
import {
  Dimensions,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useTranslation } from "../i18n";
import type { VideoBannerPosition } from "../store/settingsStore";
import { DetectedVideo, HlsVariant } from "../types";
import { findVideoByPoster } from "../utils/resolvePlayingVideo";
import { usableVariants } from "../utils/hlsVariants";

const { height: SCREEN_HEIGHT, width: SCREEN_WIDTH } = Dimensions.get("window");

interface Props {
  videos: DetectedVideo[];
  visible?: boolean;
  playingUrl?: string;
  playingPoster?: string;
  segmentBlob?: Record<string, string>;
  position?: VideoBannerPosition;
  onPreview: (video: DetectedVideo) => void;
  onDownload: (video: DetectedVideo, variant?: HlsVariant) => void;
  onDismiss: () => void;
  onToggleFullscreen?: () => void;
  onChangePosition?: (position: VideoBannerPosition) => void;
}

export function isPlayingVideo(
  video: DetectedVideo,
  playingUrl: string,
): boolean {
  const lastSegment = playingUrl.split("/").pop()?.split("?")[0];
  if (lastSegment && video.hlsInfo?.isMaster) {
    if (video.hlsInfo.variants) {
      return video.hlsInfo.variants.some((v) => v.uri.includes(lastSegment));
    }
  }
  return false;
}

export function isPlayingVideoM4S(
  videos: DetectedVideo[],
  playingUrl: string,
): DetectedVideo | null {
  const lastSegment = playingUrl.split("/").pop()?.split("?")[0];
  if (lastSegment) {
    // if m4s format
    if (lastSegment.endsWith(".m4s")) {
      const selected =
        videos.find((v) =>
          v.hlsInfo?.mediaSegments?.find((segment) =>
            segment.uri.includes(lastSegment),
          ),
        ) || null;
      if (selected) {
        return isPlayingVideoM4S(videos, selected.url);
      }
    }
    const selectedVideo =
      videos.find(
        (v) =>
          v.hlsInfo?.variants?.find((variant) =>
            variant.uri.includes(lastSegment),
          ) ||
          v.hlsInfo?.audioTracks?.find((track) =>
            track.uri?.includes(lastSegment),
          ),
      ) || null;
    if (selectedVideo && selectedVideo.hlsInfo?.isMaster) {
      return selectedVideo;
    }
    return isPlayingVideoM4S(videos, selectedVideo?.url || "");
  }
  return null;
}

export default function VideoDetectedBanner({
  videos,
  visible = true,
  playingUrl = "",
  playingPoster,
  segmentBlob = {},
  position = "top",
  onPreview,
  onDownload,
  onDismiss,
  onToggleFullscreen,
  onChangePosition,
}: Props) {
  const { t } = useTranslation();
  const [isDetailVisible, setIsDetailVisible] = React.useState(false);
  const [filteredVideos, setFilteredVideos] = React.useState<DetectedVideo[]>(
    [],
  );

  useEffect(() => {
    const byPoster = findVideoByPoster(videos, playingPoster);
    if (byPoster) {
      setFilteredVideos([byPoster]);
      return;
    }
    let playingUrlM4S = "";
    if (playingUrl.includes("blob") && segmentBlob) {
      playingUrlM4S = segmentBlob[playingUrl];
    }
    if (playingUrlM4S) {
      const playingVideo = isPlayingVideoM4S(videos, playingUrlM4S);
      if (playingVideo) {
        setFilteredVideos([playingVideo]);
        return;
      }
    }
    const hslCount = videos.filter((v) => v.type === "hls").length;
    const masterCount = videos.filter(
      (v) => v.hlsInfo?.isMaster === true,
    ).length;
    if (hslCount === 1) {
      setFilteredVideos(videos.filter((v) => v.type === "hls"));
    } else if (masterCount === 1) {
      setFilteredVideos(videos.filter((v) => v.hlsInfo?.isMaster === true));
    } else {
      const playing = videos.filter(
        (v) => isPlayingVideo(v, playingUrl) || (!!playingUrl && v.url === playingUrl),
      );
      if (playing.length > 0 || hslCount > 0) {
        setFilteredVideos(playing);
      } else {
        // Plain progressive files (e.g. <video><source src=".mp4">) have no
        // playlist to match against, so list every downloadable one.
        setFilteredVideos(videos.filter((v) => v.type === "mp4" || v.type === "webm"));
      }
    }
  }, [videos, playingUrl, playingPoster]);

  const handlePreviewFromDetail = (video: DetectedVideo) => {
    setIsDetailVisible(false);
    onPreview(video);
  };

  const handleDownloadVariant = (
    video: DetectedVideo,
    variant?: HlsVariant,
  ) => {
    setIsDetailVisible(false);
    onDownload(video, variant);
  };

  const cyclePosition = () => {
    if (!onChangePosition) return;
    const positions: VideoBannerPosition[] = ["top", "left", "right"];
    const currentIndex = positions.indexOf(position);
    const nextIndex = (currentIndex + 1) % positions.length;
    onChangePosition(positions[nextIndex]);
  };

  const containerStyle = [
    styles.overlay,
    position === "top" && { justifyContent: "flex-start" as const },
    position === "left" && { alignItems: "flex-start" as const },
    position === "right" && { alignItems: "flex-end" as const },
  ];
  const bannerStyle = [
    styles.banner,
    position === "top" && styles.bannerTop,
    position === "left" && styles.bannerLeft,
    position === "right" && styles.bannerRight,
  ];

  if (filteredVideos.length === 0) return null;

  return (
    <View
      style={[...containerStyle, !visible && { display: "none" }]}
      pointerEvents="box-none"
    >
      {/* ── Banner header ── */}
      <View style={bannerStyle}>
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <View style={styles.liveDot} />
            <Text style={styles.title}>
              {t("videosDetected", {
                count: String(filteredVideos.length),
                s: filteredVideos.length > 1 ? "s" : "",
              })}
            </Text>
          </View>

          <View style={styles.headerActions}>
            {/* Preview */}
            <TouchableOpacity
              onPress={() => onToggleFullscreen?.()}
              style={[styles.actionBtn, styles.actionBtnTeal]}
            >
              <Text style={styles.actionBtnText}>▶</Text>
            </TouchableOpacity>

            {/* Details */}
            <TouchableOpacity
              onPress={() => setIsDetailVisible(true)}
              style={[styles.actionBtn, styles.actionBtnGhost]}
            >
              <Text style={[styles.actionBtnText, styles.actionBtnTextMuted]}>
                ⬇️
              </Text>
            </TouchableOpacity>

            {/* Position toggle */}
            {onChangePosition && (
              <TouchableOpacity
                onPress={cyclePosition}
                style={[styles.actionBtn]}
              >
                <Text style={styles.positionIcon}>🔁</Text>
              </TouchableOpacity>
            )}

            {/* Dismiss */}
            <TouchableOpacity onPress={onDismiss} style={styles.closeBtn}>
              <Text style={styles.closeBtnText}>✕</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* ── Details modal ── */}
      <Modal
        visible={isDetailVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setIsDetailVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t("detectedVideos")}</Text>
              <TouchableOpacity
                onPress={() => setIsDetailVisible(false)}
                style={styles.closeBtn}
              >
                <Text style={styles.closeBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            {filteredVideos.length > 0 ? (
              <FlatList
                data={filteredVideos}
                keyExtractor={(item, index) => `${item.url}-${index}`}
                style={styles.list}
                renderItem={({ item }) => {
                  const hasVariants =
                    item.type === "hls" &&
                    item.hlsInfo &&
                    item.hlsInfo.variants.length > 0;
                  return (
                    <View
                      style={[
                        styles.videoCard,
                        isPlayingVideo(item, playingUrl) &&
                          styles.videoCardPlaying,
                      ]}
                    >
                      <View style={styles.videoInfo}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.videoUrl} numberOfLines={1}>
                            {item.type === "hls"
                              ? item.pageTitle || t("hlsStream")
                              : item.type === "dash"
                                ? item.pageTitle || t("dashStream")
                                : item.videoWidth ||
                                  item.pageTitle ||
                                  t("video")}
                          </Text>
                        </View>
                      </View>

                      {hasVariants ? (
                        <View style={styles.variantList}>
                          {usableVariants(item.hlsInfo!.variants).map((variant, vi) => (
                            <View key={vi} style={styles.variantRow}>
                              <View style={styles.variantInfo}>
                                <Text style={styles.variantResolution}>
                                  {variant.resolution || t("unknownResolution")}
                                </Text>
                              </View>
                              <TouchableOpacity
                                style={styles.downloadVariantBtn}
                                onPress={() =>
                                  handleDownloadVariant(item, variant)
                                }
                              >
                                <Text style={styles.downloadVariantBtnText}>
                                  {t("downloadBtn")}
                                </Text>
                              </TouchableOpacity>
                            </View>
                          ))}
                          <TouchableOpacity
                            style={styles.previewBtnRow}
                            onPress={() => handlePreviewFromDetail(item)}
                          >
                            <Text style={styles.previewBtnRowText}>
                              {"▶ "}
                              {t("preview")}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      ) : (
                        <View>
                          <TouchableOpacity
                            style={styles.downloadVariantBtn}
                            onPress={() => handleDownloadVariant(item)}
                          >
                            <Text style={styles.downloadVariantBtnText}>
                              ↓ Download
                            </Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  );
                }}
              />
            ) : (
              <View style={styles.emptyState}>
                <Text style={styles.emptyStateText}>
                  {t("noDownloadableVideos")}
                </Text>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  /* Full-screen transparent wrapper */
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 100,
  },

  /* ── Banner ── */
  banner: {
    backgroundColor: "#1A1A2E",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.55,
    shadowRadius: 8,
    elevation: 12,
  },
  bannerTop: {
    borderBottomWidth: 1,
    borderBottomColor: "#2A2A45",
  },
  bannerLeft: {
    borderRightWidth: 1,
    borderRightColor: "#2A2A45",
    width: SCREEN_HEIGHT * 0.82,
    position: "absolute",
    top: -46,
    transformOrigin: "bottom left",
    transform: [{ rotate: "90deg" }],
  },
  bannerRight: {
    borderLeftWidth: 1,
    borderLeftColor: "#2A2A45",
    width: SCREEN_HEIGHT * 0.75 + SCREEN_WIDTH * 0.17,
    position: "absolute",
    top: SCREEN_HEIGHT * 0.75,
    left: -SCREEN_WIDTH + SCREEN_WIDTH * 0.06,
    transformOrigin: "bottom right",
    transform: [{ rotate: "90deg" }, { translateX: 20 }],
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#4ECDC4",
  },
  title: {
    color: "#D0D0D0",
    fontSize: 13,
    fontWeight: "600",
  },

  /* Header action buttons */
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  actionBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  actionBtnTeal: {
    backgroundColor: "rgba(78,205,196,0.18)",
    borderColor: "rgba(78,205,196,0.45)",
  },
  actionBtnOrange: {
    backgroundColor: "rgba(255,160,50,0.16)",
    borderColor: "rgba(255,160,50,0.5)",
  },
  actionBtnGhost: {
    backgroundColor: "rgba(255,255,255,0.06)",
    borderColor: "rgba(255,255,255,0.12)",
  },
  actionBtnText: {
    color: "#4ECDC4",
    fontSize: 14,
    fontWeight: "700",
  },
  actionBtnTextOrange: {
    color: "#FFA032",
  },
  actionBtnTextMuted: {
    color: "#888",
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.07)",
    alignItems: "center",
    justifyContent: "center",
  },
  closeBtnText: {
    color: "#888",
    fontSize: 13,
  },
  positionIcon: {
    fontSize: 14,
  },

  /* ── Details modal ── */
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  modalContent: {
    backgroundColor: "#1A1A2E",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#2A2A45",
    overflow: "hidden",
    maxHeight: "75%",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: "#2A2A45",
  },
  modalTitle: {
    color: "#4ECDC4",
    fontSize: 14,
    fontWeight: "700",
  },
  list: {
    maxHeight: 420,
  },
  videoCard: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#2A2A45",
  },
  videoCardPlaying: {
    backgroundColor: "rgba(99,179,237,0.12)",
    borderLeftWidth: 3,
    borderLeftColor: "#63b3ed",
  },
  videoInfo: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 6,
  },
  videoUrl: {
    flex: 1,
    color: "#BBBBBB",
    fontSize: 12,
  },
  variantList: {
    marginTop: 2,
  },
  variantRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 5,
    paddingHorizontal: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#2A2A3E",
  },
  variantInfo: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  variantResolution: {
    color: "#FFF",
    fontSize: 12,
    fontWeight: "600",
    minWidth: 80,
  },
  variantBandwidth: {
    color: "#8AB4F8",
    fontSize: 11,
  },
  downloadVariantBtn: {
    backgroundColor: "#4ECDC4",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  downloadVariantBtnText: {
    color: "#1A1A2E",
    fontWeight: "700",
    fontSize: 12,
  },
  previewBtnRow: {
    alignSelf: "flex-start",
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#4ECDC4",
  },
  previewBtnRowText: {
    color: "#4ECDC4",
    fontSize: 12,
    fontWeight: "700",
  },
  emptyState: {
    paddingHorizontal: 16,
    paddingVertical: 24,
    alignItems: "center",
  },
  emptyStateText: {
    color: "#888",
    fontSize: 13,
  },
});
