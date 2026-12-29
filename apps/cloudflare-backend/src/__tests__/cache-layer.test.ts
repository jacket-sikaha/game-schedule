import { describe, expect, it } from 'vitest';
// 直接测 decorateResponse 的核心逻辑：gateway 对缓存/非缓存出口补不同的 X-Cache-Layer。
// index.ts 的 default fetch 依赖 ctx.exports 子请求编排，这里以最小方式复用同一判定函数。
import { cacheLayerOf } from '../common/edge-cache';

describe('X-Cache-Layer gateway debug header', () => {
	it('GET 且路由 TTL > 0 的请求标注 ActivityCache', () => {
		expect(cacheLayerOf(new Request('https://x.dev/naruto'))).toBe('ActivityCache');
		expect(cacheLayerOf(new Request('https://x.dev/yanyun'))).toBe('ActivityCache');
	});

	it('非缓存路由与方法标注 ActivityDirect', () => {
		expect(cacheLayerOf(new Request('https://x.dev/ics/naruto'))).toBe('ActivityDirect');
		expect(cacheLayerOf(new Request('https://x.dev/foobar'))).toBe('ActivityDirect');
		expect(cacheLayerOf(new Request('https://x.dev/naruto', { method: 'POST' }))).toBe('ActivityDirect');
	});
});
