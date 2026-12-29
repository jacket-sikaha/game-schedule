import { cors } from 'itty-router';

// 只由未缓存的 gateway 应用 CORS：缓存响应本身不带 Access-Control-Allow-Origin，
// 避免第一个请求的 Origin 被写进共享缓存后串给其它域名。
const { preflight, corsify } = cors({
	allowMethods: ['GET', 'PATCH', 'POST', 'OPTION'],
	origin: [
		'https://gameevent-frontend.pages.dev',
		'http://localhost:5173',
		'https://d7b65e5b.gameevent-frontend.pages.dev',
		'https://gameevent.sikara.asia',
		'https://ge.lee-sikaha.cloudns.ch',
		'https://ge.sikaha.dpdns.org',
	],
});

export { corsify, preflight };
