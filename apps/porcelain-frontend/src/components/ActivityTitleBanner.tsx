import { Image as ImageIcon } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { optimizeImageUrl } from "@/utils/imageUrl";

const PreviewImage = lazy(() =>
  import("antd").then((module) => ({ default: module.Image })),
);

interface ActivityTitleBannerProps {
  title: string;
  banner?: string;
}

interface PreviewPosition {
  left: number;
  top: number;
  width: number;
}

const PREVIEW_WIDTH = 236;
const PREVIEW_HEIGHT = 178;
const VIEWPORT_GAP = 12;

const getPreviewPosition = (
  trigger: HTMLButtonElement,
): PreviewPosition | null => {
  const rect = trigger.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;

  const width = Math.min(PREVIEW_WIDTH, window.innerWidth - VIEWPORT_GAP * 2);
  const height = Math.min(
    PREVIEW_HEIGHT,
    window.innerHeight - VIEWPORT_GAP * 2,
  );
  const candidates: PreviewPosition[] = [
    {
      left: rect.right + 12,
      top: rect.top + rect.height / 2 - height / 2,
      width,
    },
    {
      left: rect.left - width - 12,
      top: rect.top + rect.height / 2 - height / 2,
      width,
    },
    { left: rect.left, top: rect.bottom + 8, width },
    { left: rect.left, top: rect.top - height - 8, width },
  ];
  const fitsViewport = (position: PreviewPosition) =>
    position.left >= VIEWPORT_GAP &&
    position.left + position.width <= window.innerWidth - VIEWPORT_GAP &&
    position.top >= VIEWPORT_GAP &&
    position.top + height <= window.innerHeight - VIEWPORT_GAP;

  const position = candidates.find(fitsViewport);
  if (position) return position;

  return {
    left: Math.max(
      VIEWPORT_GAP,
      Math.min(rect.left, window.innerWidth - width - VIEWPORT_GAP),
    ),
    top: Math.max(
      VIEWPORT_GAP,
      Math.min(
        rect.top + rect.height / 2 - height / 2,
        window.innerHeight - height - VIEWPORT_GAP,
      ),
    ),
    width,
  };
};

export function ActivityTitleBanner({
  title,
  banner,
}: ActivityTitleBannerProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<PreviewPosition | null>(null);
  const [open, setOpen] = useState(false);
  const thumbnailBanner = banner ? optimizeImageUrl(banner, 480) : "";
  const fullBanner = banner ? optimizeImageUrl(banner) : "";

  useEffect(() => {
    setPreview(null);
    setOpen(false);
  }, [banner]);

  const previewVisible = preview !== null;

  useEffect(() => {
    if (!previewVisible) return;

    const closePreview = () => setPreview(null);
    window.addEventListener("scroll", closePreview, true);
    window.addEventListener("resize", closePreview);
    return () => {
      window.removeEventListener("scroll", closePreview, true);
      window.removeEventListener("resize", closePreview);
    };
  }, [previewVisible]);

  const showPreview = useCallback(() => {
    if (!thumbnailBanner || open || !triggerRef.current) return;
    setPreview(getPreviewPosition(triggerRef.current));
  }, [thumbnailBanner, open]);

  const hidePreview = useCallback(() => {
    setPreview(null);
  }, []);

  const openPreview = useCallback(() => {
    if (!fullBanner) return;
    setPreview(null);
    setOpen(true);
  }, [fullBanner]);

  const handleMouseEnter = useCallback(
    (_event: MouseEvent<HTMLButtonElement>) => showPreview(),
    [showPreview],
  );

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(":focus-visible")) showPreview();
    },
    [showPreview],
  );

  if (!thumbnailBanner) {
    return <span className="activity-title-plain">{title}</span>;
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="activity-title-trigger"
        onClick={openPreview}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={hidePreview}
        onFocus={handleFocus}
        onBlur={hidePreview}
        aria-label={`查看《${title}》Banner 大图`}
      >
        <span className="activity-title-text">{title}</span>
        <ImageIcon className="activity-title-icon" size={14} aria-hidden="true" />
      </button>

      {open && (
        <Suspense fallback={null}>
          <PreviewImage
            src={fullBanner}
            alt={title}
            tabIndex={-1}
            aria-hidden="true"
            referrerPolicy="no-referrer"
            styles={{
              root: {
                position: "absolute",
                width: 0,
                height: 0,
                overflow: "hidden",
                pointerEvents: "none",
              },
            }}
            preview={{
              open: true,
              src: fullBanner,
              alt: title,
              onOpenChange: setOpen,
              zIndex: 1100,
            }}
          />
        </Suspense>
      )}

      {preview &&
        createPortal(
          <div
            className="banner-hover-card"
            style={{
              left: preview.left,
              top: preview.top,
              width: preview.width,
            }}
            aria-hidden="true"
          >
            <img
              src={thumbnailBanner}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
            />
            <span>{title}</span>
          </div>,
          document.body,
        )}
    </>
  );
}
