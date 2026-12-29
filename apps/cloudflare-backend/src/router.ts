import { AutoRouter, error, IRequest, json, StatusError } from 'itty-router';
import { getAKEventWithDetailTime } from './Arknights/util';
import { BAData } from './ba/DataType';
import { handleBAData } from './ba/util';
import {
	applyWorkerCachePolicy,
	CalendarActivityResult,
	createImageProxyHandler,
	fetchJson,
} from './common';
import { getFGOEventWithDetailTime, getImgBanner } from './fgo/util';
import { GamekeeData } from './gamekee/DataType';
import { handleGamekeeEvent } from './gamekee/util';
import { getPunishingEvent, getWutheringWavesEvent } from './kuro-game/util';
import { getSnowBreakEventData } from './snowbreak/util';
import { getActivities } from './endfield';
import { getGenshinCalendarPayload } from './genshin/announcement';
import { getNteEventData } from './nte/util';
import { getZzzEventData } from './zzz/util';
import { getUmamusumeEventData } from './umamusume/util';
import { getNarutoEventData } from './naruto/util';
import { getYanyunEventData } from './yanyun/util';
import { getIcsResponse, IcsEnv, isIcsGameKey } from './ical';
import { handleMcpRequest } from './mcp/handler';

export type CFArgs = [Env, ExecutionContext];

/** 上游单次请求超过该时间就终止，避免异常长尾拖住请求；交给上层/缓存兜底。 */
const STARRAIL_UPSTREAM_TIMEOUT_MS = 10_000;
const GAMEKEE_IMAGE_ALLOWED_HOSTS = new Set([
	'cdnimg-v2.gamekee.com',
	'cdnimg.gamekee.com',
]);
const MIHOYO_IMAGE_ALLOWED_HOSTS = new Set([
	'sdk-webstatic.mihoyo.com',
	'webstatic.mihoyo.com',
]);
const MIHOYO_IMAGE_DIRECT_TIMEOUT_MS = 4_000;
const IMAGE_PROXY_FALLBACK_TIMEOUT_MS = 6_000;

const gamekeeImageProxy = createImageProxyHandler({
	allowedHosts: GAMEKEE_IMAGE_ALLOWED_HOSTS,
	label: 'Gamekee',
	cacheTtlSeconds: 86_400,
	referer: 'https://www.gamekee.com/',
});

const mihoyoImageProxy = createImageProxyHandler({
	allowedHosts: MIHOYO_IMAGE_ALLOWED_HOSTS,
	label: 'miHoYo',
	cacheTtlSeconds: 86_400,
	timeoutMs: MIHOYO_IMAGE_DIRECT_TIMEOUT_MS,
	preferFallback: true,
	fallback: {
		createUrl: (target) =>
			new URL(`https://wsrv.nl/?url=${encodeURIComponent(target.toString())}`),
		timeoutMs: IMAGE_PROXY_FALLBACK_TIMEOUT_MS,
	},
});

const router = AutoRouter<IRequest, CFArgs>({
	// 缓存策略只负责响应头；CORS / X-Edge-Ingress 留在未缓存的 gateway。
	finally: [applyWorkerCachePolicy],
});

router
	// GET todos - just return some data!
	.get('/todos', (_, env, ctx) => env.VITE_PCR_API)

	.get('/pcr', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			// const response = await fetch(env.VITE_PCR_API);
			// const data: any = await response.json();
			return { code: 200, data: [] };
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/genshin', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			// 用公告正文校准时间：列表里的 start_time 对祈愿类公告会偏 5 天左右。
			// 用户直连路由给正文层短预算，超时就回退列表数据。
			const group = await getGenshinCalendarPayload(env.VITE_GENSHIN_API, {
				contentTimeoutMs: 3_000,
				contentRetries: 0,
			});
			return group as unknown as CalendarActivityResult;
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/starrail', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const starrail = await fetchJson<any>(env.VITE_STARRAIL_API, {
				signal: AbortSignal.timeout(STARRAIL_UPSTREAM_TIMEOUT_MS),
			});
			const data = starrail.data?.list.find((item: { type_id: number }) => item.type_id === 4);
			return data;
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/fgo', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getFGOEventWithDetailTime(env.VITE_FGO_PROXY_API);
			return { code: 200, data };
		} catch (error: any) {
			throw new StatusError(typeof error?.status === 'number' ? error.status : 500, error.message);
		}
	})

	.get('/fgoproxy', async (_, env, ctx) => {
		try {
			const data = await fetch(env.VITE_FGO_PROXY_API);
			return { code: 200, data: await data.text() };
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/ak', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getAKEventWithDetailTime(env.VITE_AKEventList_API, env.VITE_AKEventDetail_API);
			return { code: 200, data };
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/mc', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getWutheringWavesEvent(env);
			return { code: 200, data };
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/pns', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getPunishingEvent(env.VITE_KURO_WIKI_GAME_API);
			return { code: 200, data };
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/ba', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			// const tmp = await fetch('https://bluearchive-cn.com/api/news/list?pageIndex=1&pageNum=350&type=1');
			const res = await fetchJson<BAData>(env.VITE_BA_API);
			let data = {
				code: 200,
				data: handleBAData(res),
			};
			return data;
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/ba-jp', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const res = await fetchJson<GamekeeData>(env.VITE_BA_JP_API, {
				headers: {
					'game-alias': 'ba',
				},
			});
			let data = {
				code: 200,
				data: handleGamekeeEvent(res.data),
			};
			return data;
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/nikke', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const res = await fetchJson<GamekeeData>(env.VITE_NIKKE_API, {
				headers: {
					'game-alias': 'nikke',
				},
			});
			let data = {
				code: 200,
				data: handleGamekeeEvent(res.data),
			};
			return data;
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/cbjq', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getSnowBreakEventData(env.VITE_SNOWBREAK_API);
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/endfield', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getActivities(env.VITE_ENDFIELD_API);
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/nte', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getNteEventData(env.VITE_NTE_API);
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/zzz', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getZzzEventData(env.VITE_ZZZ_API);
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	.get('/umamusume', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getUmamusumeEventData(env.VITE_UMAMUSUME_API);
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			console.log('error:', error);
			throw new StatusError(typeof error?.status === 'number' ? error.status : 500, error.message);
		}
	})

	.get('/naruto', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getNarutoEventData();
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			throw new StatusError(typeof error?.status === 'number' ? error.status : 500, error.message);
		}
	})

	.get('/yanyun', async (_, env, ctx): Promise<CalendarActivityResult> => {
		try {
			const data = await getYanyunEventData();
			return {
				code: 200,
				data,
			};
		} catch (error: any) {
			throw new StatusError(typeof error?.status === 'number' ? error.status : 500, error.message);
		}
	})

	.get('/ics/:game', async (request, env) => {
		const pathMatch = new URL(request.url).pathname.match(/^\/ics\/([^/]+)$/);
		const game = pathMatch ? decodeURIComponent(pathMatch[1]) : request.params?.game;
		if (!game || !isIcsGameKey(game)) {
			throw new StatusError(404, `Unknown game: ${game ?? ''}`);
		}

		try {
			return await getIcsResponse(game, request, env as IcsEnv);
		} catch (error: any) {
			const status = typeof error?.status === 'number' ? error.status : 500;
			throw new StatusError(status, error?.message ?? 'iCal request failed');
		}
	})

	.get('/gamekee-img', gamekeeImageProxy)

	.get('/mihoyo-img', mihoyoImageProxy)

	.get('/imgfromhtml', async (_) => {
		try {
			const data = getImgBanner(`<p class="p">
			<img src="//i0.hdslb.com/bfs/game/e0dece0d867b9dd83e9030d289a6ddae1a9590f7.png" alt="" />
		</p>
		<p class="p">
			<img src="//i0.hdslb.com/bfs/game/4eda66d6f82b88c2903ff8a660cecac077c0821a.png" alt="" />
		</p>
		<p class="p">
			<span style="color:#003399;">◆</span>活动时间<span style="color:#003399;">◆</span>
		</p>
		<p class="p">
			2024年7月25日（周四）维护后~8月11日（周日）13:59为止
		</p>
		<p class="p">
			<br />
		</p>
		<p class="p">
			<img src="//i0.hdslb.com/bfs/game/646d58b443193dd98e95b9452749b893a3335a93.png" alt="" />
		</p>
		`);
			return { code: 200, data };
		} catch (error: any) {
			throw new StatusError(500, error.message);
		}
	})

	// Remote MCP endpoint (stateless Streamable HTTP; rate limited in handler)
	.all('/mcp', (request, env) => handleMcpRequest(request, env))

	// *any* HTTP method works, even ones you make up
	.puppy('/secret', () => 'Because why not?')

	// return a 404 for anything else
	.all('*', () => error(404));

export { router };
