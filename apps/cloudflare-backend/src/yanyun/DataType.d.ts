/** How a time bound was obtained. */
export type YanyunBoundPrecision = 'exact' | 'date' | 'anchor' | 'duration';

/**
 * 一条来自《燕云十六声》官网新闻正文的活动/限时上架窗口。
 *
 * 核心字段与 CalendarActivityResult.data 的条目兼容；附加字段用于审计时间来源。
 */
export interface YanyunActivity {
	/** 稳定 ID：yanyun_<文章ID>_<标题|开始|结束的 FNV-1a 哈希> */
	id: string;
	title: string;
	/** 北京时间 YYYY-MM-DD HH:mm */
	start_time: string;
	/** 北京时间 YYYY-MM-DD HH:mm（当前策略只产出两端完整的区间，因此运行时始终存在） */
	end_time: string;
	banner?: string;
	/** 官网 PC 详情页，固定为 https://www.yysls.cn/news/official/...html */
	linkUrl: string;
	/** 详情页 .artDate .txt 的发布日期（URL 路径日期不可信） */
	publishDate: string;
	/** 详情页 .artTitle 的原始文章标题 */
	articleTitle: string;
	/** exact=正文给出时刻；date=只有日期，按约定取 05:00/23:59；anchor=版本更新后等按 05:00；duration=限时 N 天推算 */
	startPrecision: YanyunBoundPrecision;
	endPrecision: YanyunBoundPrecision;
	/** 命中的官方正文原句（用于人工复核） */
	evidence: string;
}

/** parseYanyunRange 的返回值（不含标题）。 */
export interface YanyunTimeRange {
	start_time: string;
	end_time: string;
	startPrecision: Exclude<YanyunBoundPrecision, 'duration'>;
	endPrecision: YanyunBoundPrecision;
}

export interface YanyunListItem {
	title: string;
	url: string;
	label: string;
	summary: string;
	/** 列表只有 M/D，没有年份和时分秒；不能当作发布日或活动开始。 */
	listDate: string;
}

export interface YanyunTextBlock {
	text: string;
	/** 真正的 h1-h6，或整段加粗的短标题（公众号模板）。 */
	heading: boolean;
	headingKind?: 'semantic' | 'emphasis';
	tag: string;
}

/** 按 DOM 顺序保留标题、正文和正文内图片的小节；用于把标题—时间—图隔离到同一活动。 */
export interface YanyunSection {
	heading: string;
	headingKind?: 'semantic' | 'emphasis';
	blocks: YanyunTextBlock[];
	/** 本节内可用的图片（已去掉全篇重复的分隔图/占位图，按 DOM 顺序）。 */
	images: string[];
	/** 与 images 对齐：每张图位于第几个文本块之前（0=正文前，blocks.length=正文后）。 */
	imageTextIndexes?: number[];
}

export interface YanyunDetail {
	title: string;
	/** 北京时间发布日期 YYYY-MM-DD（来自详情 .artDate .txt）。 */
	publishDate: string;
	/** 正文 .artText 第一张可用的绝对图片 URL；没有则为空串。 */
	banner: string;
	blocks: YanyunTextBlock[];
	/** DOM 顺序的小节；手工构造的旧夹具可以不带，抽取时退回整篇 blocks。 */
	sections?: YanyunSection[];
	/** 去掉 style/script/注释后的可读文字数。 */
	textLength: number;
	imageCount: number;
	/** 有图但无任何可读文字（版本更新公告常见），应跳过而不是报错。 */
	imageOnly: boolean;
}
