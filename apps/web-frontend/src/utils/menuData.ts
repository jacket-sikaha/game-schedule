import { lazy } from "react";

// 懒加载组件 要配合Suspense使用，避免白屏问题
// fast fresh问题 懒加载的组件里不能额外再导出别的东西
// export const Genshin2 = lazy(() => import("../pages/Genshin"));

export const Genshin = lazy(() => import("@/pages/Genshin"));
export const StarRail = lazy(() => import("@/pages/StarRail"));
export const Zzz = lazy(() => import("@/pages/zzz"));
export const FGO = lazy(() => import("@/pages/FGO"));
export const Arknights = lazy(() => import("@/pages/Arknights"));
export const WutheringWaves = lazy(() => import("@/pages/wuthering-waves"));
export const Pns = lazy(() => import("@/pages/Pns"));
export const Ba = lazy(() => import("@/pages/ba"));
export const Nikke = lazy(() => import("@/pages/nikke"));
export const BaJp = lazy(() => import("@/pages/ba-jp"));
export const SnowBreak = lazy(() => import("@/pages/snow-break"));
export const EndField = lazy(() => import("@/pages/end-field"));
export const NTE = lazy(() => import("@/pages/nte"));
export const Umamusume = lazy(() => import("@/pages/umamusume"));
export const Naruto = lazy(() => import("@/pages/naruto"));
export const Yanyun = lazy(() => import("@/pages/yanyun"));
