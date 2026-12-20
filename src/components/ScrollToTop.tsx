import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

const AUTH_PATHS = new Set(["/login", "/register", "/registreren", "/word-lid", "/wordlid"]);
const VIDEO_DETAIL_PATH_REGEX = /^\/videos?\/[^/]+$/i;

export function ScrollToTop() {
  const { pathname } = useLocation();
  const prevPathRef = useRef(pathname);

  useEffect(() => {
    const prevClean = prevPathRef.current.toLowerCase().replace(/\/+$/, "");
    const nextClean = pathname.toLowerCase().replace(/\/+$/, "");
    const isAuthTransition = AUTH_PATHS.has(prevClean) && AUTH_PATHS.has(nextClean);
    const isVideoTransition =
      VIDEO_DETAIL_PATH_REGEX.test(prevClean) && VIDEO_DETAIL_PATH_REGEX.test(nextClean);
    prevPathRef.current = pathname;

    // Smooth-scroll during /login <-> /register and /video/:a <-> /video/:b transitions so the sliding animation stays fluid
    if (isAuthTransition || isVideoTransition) {
      if (window.scrollY > 24) {
        window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
      }
      return;
    }

    // Only reset window scroll position to top when navigating to a different page/route (pathname change)
    // Do not scroll to top on in-page query string changes (such as selecting a topic, filter, or tab)
    window.scrollTo({
      top: 0,
      left: 0,
      behavior: "instant" as ScrollBehavior,
    });
  }, [pathname]);

  return null;
}
