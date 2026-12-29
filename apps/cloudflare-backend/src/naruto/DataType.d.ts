/**
 * 腾讯游戏社区（apps.game.qq.com/wmp）《火影忍者》手游官方公告接口类型。
 * 列表：searchNewsKeywordsList（p0=25, id=18812）。
 * 详情：public/searchNews.php?p0=25&p1=1&source=web_ingame&id=<iNewsId>。
 * 上游字段大多是字符串，id 也可能被序列化成 number，因此这里保留宽松联合类型。
 */
export interface NarutoCoverItem {
	url?: string;
	urlCI?: string;
	type?: string;
	id?: number;
	imgType?: string;
	size?: string;
}

export interface NarutoNewsListItem {
	iNewsId: string | number;
	sTitle: string;
	sIdxTime?: string;
	sCreated?: string;
	sIMG?: string;
	sCoverList?: NarutoCoverItem[];
	sAuthor?: string;
	sTagIds?: string;
}

export interface NarutoNewsListMsg {
	result?: NarutoNewsListItem[];
	total?: number | string;
	pagesize?: number | string;
	totalpage?: number | string;
	page?: number | string;
}

export interface NarutoNewsListPayload {
	status: number | string;
	msg?: NarutoNewsListMsg | string | null;
	data?: unknown;
	from?: string;
}

export interface NarutoNewsDetail {
	iNewsId?: string | number;
	sTitle?: string;
	sContent?: string;
	sIdxTime?: string;
	sCreated?: string;
	sIMG?: string;
	sCoverList?: NarutoCoverItem[];
	sAuthor?: string;
	sUrl?: string;
}

export interface NarutoNewsDetailPayload {
	status: number | string;
	msg?: NarutoNewsDetail | string | null;
	data?: unknown;
	from?: string;
}
