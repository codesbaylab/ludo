// usage: node build.mjs preview <reel>   -> out/prev-<reel>-<scene>.png (one frame per scene)
//        node build.mjs render <reel>    -> out/<reel>.mp4 (needs audio/<reel>-N.mp3)
import {createRequire} from 'node:module';
const {chromium}=createRequire('/opt/node-tools/')('playwright');
import {spawn,execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const [,,mode,reel]=process.argv;
const dir=path.dirname(new URL(import.meta.url).pathname);
const cfg=fs.existsSync(`${dir}/config.json`)?JSON.parse(fs.readFileSync(`${dir}/config.json`)):{};
const FPS=30,PAD=.55;
const nScenes={promo:6,guide:8,refer:6}[reel];
const durs=[];
for(let i=1;i<=nScenes;i++){const f=`${dir}/audio/${reel}-${i}.mp3`;
  durs.push(fs.existsSync(f)?parseFloat(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',f]).toString())+PAD+.15:6)}
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1080,height:1920}});
await page.goto('file://'+dir+'/reel.html');await page.evaluate(()=>document.fonts.ready);
const total=await page.evaluate(([r,c])=>R.setup(r,c),[reel,{durs,handle:cfg.handle,keyword:cfg.keyword}]);
if(mode==='preview'){
  const starts=await page.evaluate(()=>R.starts);
  for(let i=0;i<nScenes;i++){const t=starts[i]+Math.min(durs[i]-.3,3.4);
    await page.evaluate(t=>R.frame(t),t);await page.screenshot({path:`${dir}/out/prev-${reel}-${i+1}.png`})}
  console.log('total',total.toFixed(1),'s',durs.map(d=>d.toFixed(1)).join(','));
}else{
  const noAudio=!fs.existsSync(`${dir}/audio/${reel}-1.mp3`);
  const vid=`${dir}/out/${reel}-silent.mp4`;
  const ff=spawn('ffmpeg',['-y','-f','image2pipe','-framerate',String(FPS),'-c:v','mjpeg','-i','-','-c:v','libx264','-pix_fmt','yuv420p','-crf','18','-preset','fast',vid],{stdio:['pipe','inherit','inherit']});
  const n=Math.floor(total*FPS);
  for(let f=0;f<n;f++){await page.evaluate(t=>R.frame(t),f/FPS);
    const buf=await page.screenshot({type:'jpeg',quality:92});
    if(!ff.stdin.write(buf))await new Promise(r=>ff.stdin.once('drain',r));
    if(f%150===0)console.log(`frame ${f}/${n}`)}
  ff.stdin.end();await new Promise(r=>ff.on('close',r));
  if(!noAudio){ // per-scene voice padded to scene length, concatenated, muxed
    const parts=[];for(let i=0;i<nScenes;i++){const p=`${dir}/out/${reel}-a${i+1}.wav`;
      const src=fs.existsSync(`${dir}/audio/${reel}-${i+1}.mp3`)?['-i',`${dir}/audio/${reel}-${i+1}.mp3`]:['-f','lavfi','-t','1','-i','anullsrc=r=44100:cl=stereo'];
      execFileSync('ffmpeg',['-y',...src,'-af',`adelay=150|150,apad=whole_dur=${durs[i]}`,'-ar','44100','-ac','2',p]);parts.push(p)}
    fs.writeFileSync(`${dir}/out/${reel}-list.txt`,parts.map(p=>`file '${p}'`).join('\n'));
    execFileSync('ffmpeg',['-y','-f','concat','-safe','0','-i',`${dir}/out/${reel}-list.txt`,'-i',vid,'-map','1:v','-map','0:a','-c:v','copy','-c:a','aac','-b:a','192k','-shortest',`${dir}/out/${reel}.mp4`]);
  }else fs.copyFileSync(vid,`${dir}/out/${reel}.mp4`);
  console.log('done',`out/${reel}.mp4`,total.toFixed(1)+'s');
}
await browser.close();
