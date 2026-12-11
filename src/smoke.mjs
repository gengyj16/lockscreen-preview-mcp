// 冒烟测试: 直接对活体预览工具跑一遍 ops(需 app 已带调试端口启动并加载了主题)。
import { CDP } from './cdp.mjs';
import * as ops from './ops.mjs';
import { writeFileSync } from 'node:fs';

const cdp = new CDP({ port: Number(process.env.LSVT_PORT || 9222) });
const weatherPlatforms = process.argv.includes('--weather-platforms');
if (weatherPlatforms) {
  try {
    const cases = [
      ['next', { day: 'today', weather: 1, air: 1, currentTemp: 24, highTemp: 29, lowTemp: 18, humidity: 55, wind: 'NE', dressing: 4, sport: 1, cold: 1, carWash: 1 }],
      ['huawei', { day: 'tomorrow', weather: 46, air: 2, currentTemp: 25, highTemp: 30, lowTemp: 19, humidity: 60, wind: 'SW', dressing: 5, sport: 2, cold: 2, carWash: 3 }],
      ['oppo', { day: 'tomorrow', weather: 6, dayWeather: 59, nightWeather: 68, air: '良', currentTemp: 26, highTemp: 31, lowTemp: 20, humidity: 66, wind: '西南', windPower: 2, windSpeed: 18, visibility: 9000, uv: 3 }],
      ['vivo', { weather: '晴', currentTemp: 27, highTemp: 32, lowTemp: 21, windPower: 4, wind: '北' }],
    ];
    for (const [platform, args] of cases) {
      await ops.setPlatform(cdp, platform);
      const r = await ops.setWeather(cdp, args);
      console.log('weather:' + platform.padEnd(6), '→', r.mode, JSON.stringify(r.current));
    }
    await ops.setPlatform(cdp, 'next');
    console.log('\n✅ weather 平台冒烟通过');
  } catch (e) {
    console.error('❌ weather 平台冒烟失败:', e.message); process.exitCode = 1;
  } finally { cdp.close(); }
  process.exit(process.exitCode || 0);
}
try {
  console.log('status        →', JSON.stringify(await ops.status(cdp)));
  const res = await ops.listResolutions(cdp);
  console.log('resolutions   →', res.current, '| 共', res.list.length, '项');
  const shot = await ops.shotPreview(cdp);
  writeFileSync('/tmp/lsvt_mcp_smoke.png', Buffer.from(shot.base64, 'base64'));
  console.log('screenshot    →', shot.mimeType, shot.base64.length, 'chars → /tmp/lsvt_mcp_smoke.png');
  const canvas = await ops.canvasInfo(cdp);
  console.log('canvas_info   →', `${canvas.screen.width}x${canvas.screen.height}`, 'rect', `${Math.round(canvas.rect.width)}x${Math.round(canvas.rect.height)}`, 'scale', `${canvas.scale.x.toFixed(3)}x${canvas.scale.y.toFixed(3)}`);
  const regions = await ops.listHitRegions(cdp, { visibleOnly: true });
  const buttons = regions.filter(r => r.kind === 'ButtonTrigger');
  console.log('hit_regions   →', regions.length, '可见区 | ButtonTrigger', buttons.length);
  if (buttons[0]) {
    console.log('first_button  →', buttons[0].id, `${buttons[0].x},${buttons[0].y},${buttons[0].w},${buttons[0].h}`, buttons[0].xml || '');
  }
  if (process.argv.includes('--inspect-panel')) {
    const r = await ops.inspectPanel(cdp, { panel: '黄历数据', includeOptions: true, bodyLimit: 30 });
    console.log('inspect      →', JSON.stringify({ titles: r.titles, labels: r.labels.length, inputs: r.inputs.length, selects: r.selects.length, buttons: r.buttons.length, warnings: r.warnings }));
  }
  const tapArg = process.argv.find(a => a.startsWith('--tap-hit='));
  if (tapArg) {
    const id = tapArg.split('=')[1];
    const r = await ops.tapHitRegion(cdp, { id });
    console.log('tap_hit       →', id, 'point', JSON.stringify(r.tapPoint), r.warning ? ('⚠ ' + r.warning) : 'OK');
  }
  if (process.argv.includes('--weather')) {
    const r = await ops.setWeather(cdp, { day: 'today', weather: 1, air: 1, currentTemp: 24, highTemp: 29, lowTemp: 18, humidity: 55, wind: 'NE', dressing: 4, sport: 1, cold: 1, carWash: 1 });
    console.log('weather       →', JSON.stringify(r.current), r.warning ? ('⚠ ' + r.warning) : 'OK');
  }
  if (process.argv.includes('--calendar')) {
    const r = await ops.setCalendar(cdp, {
      almanac: { caishen: '测试财神位', yi: '测试宜 出行', ji: '测试忌 动土', fushen: '测试福神' },
      constellation: { signName: '白羊座', loveStar: 4, loveDes: '测试爱情描述', luckyColor: '测试蓝', luckyNumber: 8, healthStar: 3, matchSign: '天秤座' },
      events: [{ year: 2026, event: '测试大事件一' }, { year: 2027, event: '测试大事件二' }],
    });
    console.log('calendar      →', JSON.stringify({ almanac: r.current.almanac && { caishen: r.current.almanac.caishen, yi: r.current.almanac.yi }, constellation: r.current.constellation && { signName: r.current.constellation.signName, loveStar: r.current.constellation.loveStar }, events: r.current.events?.slice(0, 2) }), r.warnings?.length ? ('⚠ ' + r.warnings[0]) : 'OK');
  }
  if (process.argv.includes('--system-ops')) {
    const r = await ops.setSystemOps(cdp, { steps: 12345, calls: 2, sms: 3, province: '上海市', city: '市辖区', district: '浦东新区', address: '测试地址', volumeType: '通知', volume: 42, sensorType: '重力', sensorX: 1.2, sensorY: 8.8, sensorZ: -0.5, musicProgress: 15 });
    console.log('system_ops    →', JSON.stringify({ current: r.current, vars: r.vars }));
  }
  const errs = await ops.getErrors(cdp);
  const firstErr = errs[0] ? (typeof errs[0] === 'string' ? errs[0] : errs[0].text || JSON.stringify(errs[0])) : '';
  console.log('errors        →', errs.length, '条', firstErr ? ('(如: ' + firstErr.slice(0, 30) + ')') : '');
  console.log('\n✅ ops 冒烟通过');
} catch (e) {
  console.error('❌ 冒烟失败:', e.message); process.exitCode = 1;
} finally { cdp.close(); }
