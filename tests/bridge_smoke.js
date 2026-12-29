/* Optional: Playwright and its Chromium in a disposable Linux profile. No live logins. */
'use strict';
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-bridge-'));
const env = {...process.env, HOME:dir, XDG_CONFIG_HOME:dir+'/config', XDG_DATA_HOME:dir+'/share',
  XDG_CACHE_HOME:dir+'/cache', TZ:'Asia/Ho_Chi_Minh'};
const here = path.resolve(__dirname,'..');
const app = dir+'/share/lifeprint/app';
const extension = app+'/lifeprint/bridge';
const native = dir+'/config/google-chrome/NativeMessagingHosts';
const screenshotDir = process.argv[2];
const today = new Intl.DateTimeFormat('en-GB',{timeZone:env.TZ}).format(new Date());
const fixtures = {
  '/tests/12/hsk-3/':'<h1>HSK 3 Sample test</h1><table><tr><td>'+today+' Luyện tập Listening</td>'+
    '<td>8/10</td><td>0:15:24</td><td><a href="/tests/12/hsk-3/results/999/">Xem chi tiết</a></td></tr></table>',
  '/tests/12/hsk-3/results/999/':'<h1>Kết quả luyện tập: HSK 3 Sample test Listening</h1>'+
    '<div>Kết quả làm bài 8/10 Thời gian hoàn thành 0:15:24 Trả lời sai 1 câu hỏi Bỏ qua 1 câu hỏi</div>'+
    '<table><tr><td>[HSK Listening] True or false</td><td>8</td><td>1</td><td>1</td></tr></table>',
  '/hom-nay':'<div id="hnRing">12 /45 phút</div><div id="hnExam" hidden>Mục tiêu 8.0</div>'+
    '<button id="stBtn"><span aria-hidden="true">3 ngày liên tiếp</span></button><table class="parts-table">'+
    '<tr><th>Ngày</th><th>Kỹ năng</th><th>Bài</th><th>Kết quả</th></tr>'+
    '<tr><td>'+today.slice(0,5)+'</td><td>Speaking</td><td>Practice</td><td>7.5</td></tr>'+
    '<tr hidden><td>'+today+'</td><td>Reading</td><td>Filtered</td><td>5/10</td></tr>'+
    '<tr aria-hidden="true"><td>'+today+'</td><td>Listening</td><td>Filtered</td><td>4/10</td></tr>'+
    '<tr style="transform:scale(0)"><td>'+today+'</td><td>Writing</td><td>Filtered</td><td>5.5</td></tr>'+
    '<tr><td>'+today+'</td><td>Speaking</td><td>Hidden score</td><td style="visibility:hidden">6</td></tr>'+
    '<tr><td>'+today.slice(0,5)+'</td><td>Reading</td><td>Passage 2</td><td>9/12</td></tr></table>',
};
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function main() {
  let browser, server;
  try {
    execFileSync('python3',['scripts/deploy.py','install','--stage',dir],{cwd:here,env});
    // Chromium and Chrome for Testing look in their own user data directory.
    const profile=dir+'/profile';
    for (const name of [profile,dir+'/config/chromium',dir+'/config/google-chrome-for-testing']) {
      fs.mkdirSync(name,{recursive:true});
      fs.symlinkSync(native,name+'/NativeMessagingHosts');
    }
    browser = await chromium.launchPersistentContext(profile,{
      channel:'chromium',headless:true,env,timezoneId:env.TZ,
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    browser.setDefaultTimeout(7000);
    const worker=browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const popupUrl=worker.url().replace('worker.js','popup.html');
    assert.match(popupUrl,/^chrome-extension:\/\/fepogmdejphajjmikppglabjgioiolki\//);
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://**/*',route=>{
      const body=fixtures[new URL(route.request().url()).pathname];
      return body ? route.fulfill({contentType:'text/html; charset=utf-8',body}) : route.abort();
    });
    const check = async () => {
      await page.goto(popupUrl);
      await page.waitForSelector('#retry:enabled');
      console.log(await page.innerText('#status'),await page.innerText('#queue'));
      return page.locator('#status').innerText();
    };
    assert.equal(await check(),'Connected to Lifeprint');
    const first=await page.inputValue('#session');
    assert.match(first,/^[a-f0-9-]{36}$/);
    const profileConfig=dir+'/config/lifeprint/config.json';
    const config=JSON.parse(fs.readFileSync(profileConfig));
    fs.writeFileSync(profileConfig,JSON.stringify({...config,enabled:false}));
    const go = async url => { await page.goto(url); await sleep(1300); };
    await go('https://study4.com/tests/12/hsk-3/results/999/');
    assert.equal(await check(),'Sync paused');
    assert.equal(await page.innerText('#queue'),'1 pending');
    assert.match(await page.innerText('#error'), /disable the extension to stop collection/);
    await go('https://www.metroielts.com/hom-nay');
    assert.equal(await check(),'Sync paused');
    const metro = await worker.evaluate(async () => {
      const {queue} = await chrome.storage.local.get('queue');
      return queue.filter(r => r.source === 'metroielts');
    });
    assert.deepEqual(metro.filter(r => r.kind === 'test').map(r => r.skill), ['Reading', 'Speaking']);
    const daily = metro.find(r => r.kind === 'day');
    assert.equal(daily.minutes, 12);
    assert.equal(daily.target, undefined);
    assert.equal(daily.streak, undefined);
    assert.doesNotMatch(JSON.stringify(metro), /Filtered|Passage 2|Practice|Hidden score/);
    fs.writeFileSync(profileConfig,JSON.stringify(config));
    await page.click('#retry');
    await page.waitForSelector('#status[data-state="connected"]');
    assert.equal(await page.innerText('#queue'),'Queue empty');
    await go('https://study4.com/tests/12/hsk-3/');
    await go('https://www.metroielts.com/hom-nay');
    await page.reload();
    await sleep(1300);
    // An upgrade drops retired queue entries before contacting the host.
    await worker.evaluate(async()=>{
      const {synced}=await chrome.storage.local.get('synced');
      await chrome.storage.local.set({queue:[{source:'duolingo',kind:'day'}], synced:{...synced,duolingo:1}});
    });
    assert.equal(await check(),'Connected to Lifeprint');
    assert.equal(await page.inputValue('#session'),first);
    assert.equal(await page.locator('#duolingo').count(),0);
    assert.equal(await worker.evaluate(async()=>Object.hasOwn((await chrome.storage.local.get('synced')).synced,'duolingo')),false);
    for (const source of ['study4','metroielts'])
      assert.notEqual(await page.innerText('#'+source),'No sync yet');
    assert.equal(await page.innerText('#queue'),'Queue empty');
    assert.equal(await page.innerText('#error'),'');
    for (const colorScheme of ['light','dark']) {
      await page.emulateMedia({colorScheme});
      if (screenshotDir) await page.locator('body').screenshot({path:screenshotDir+'/popup-'+colorScheme+'.png'});
    }
    await page.click('summary');
    await page.locator('#session').focus();
    assert.equal(await page.evaluate(()=>window.getSelection().toString()),first);
    if (screenshotDir) await page.locator('body').screenshot({path:screenshotDir+'/popup-details.png'});
    server=spawn('python3',['-u','-c',
      'from lifeprint.stats_ui import StatsLocalServer; from lifeprint.config import Paths; '+
      's=StatsLocalServer(Paths.current()).start(); print(s.base_url); input()'],{cwd:app,env,stdio:['pipe','pipe','inherit']});
    const base=(await once(server.stdout,'data'))[0].toString().trim();
    for (const [width,height,theme] of [[1366,768,'light'],[1920,1080,'dark'],[720,900,'dark']]) {
      await page.setViewportSize({width,height});
      await page.goto(base+'/index.html?tab=life&theme='+theme);
      await page.waitForSelector('#report-day');
      await page.click('[data-subview="sec-languages"]');
      await page.waitForSelector('.language-record');
      assert.equal(await page.locator('.language-record').count(),4);
      assert.match(await page.locator('#sec-languages').innerText(),/Band 7.5/);
      assert.equal(await page.locator('.language-score b').first().innerText(),'8/10');
      assert.equal(await page.locator('.language-score small').first().innerText(),'88.9% accuracy');
      assert.doesNotMatch(await page.locator('#sec-languages').innerText(),/Duolingo/);
      assert.equal(await page.locator('.language-group').count(),2);
      const detail=page.locator('.language-record summary').first();
      await detail.focus();
      await page.keyboard.press('Enter');
      assert.match(await page.locator('#sec-languages').innerText(),/True or false/);
      assert.doesNotMatch(await page.locator('#sec-languages').innerText(),/Date seen/);
      assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('.language-record[open]').count(),0);
      await detail.click();
      if (screenshotDir) {
        await page.screenshot({path:screenshotDir+'/report-'+width+'.png'});
        await page.locator('#sec-languages').screenshot({path:screenshotDir+'/language-'+width+'.png'});
      }
      console.log('OK',width,height,theme);
    }
    assert.deepEqual(errors,[]);
  } finally {
    server?.kill();
    await browser?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
