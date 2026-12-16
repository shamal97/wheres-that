const fs=require('fs');const {PNG}=require('/tmp/work/node/node_modules/pngjs');
eval(fs.readFileSync('/tmp/work/app/core.js','utf8')+';Object.assign(globalThis,{makeTerrain,castRay,bearingTo,distance,drop,rotMat,mulMV,azEl,screenRay,D2R,R2D})');
let n=0;const load=async url=>{n++;const r=await fetch(url);if(!r.ok)throw 0;return PNG.sync.read(Buffer.from(await r.arrayBuffer())).data;};
(async()=>{
 const T=makeTerrain(load);
 const o={lat:47.6295,lon:-122.3600}, s={lat:46.8529,lon:-121.7604,h:4392};
 const az=bearingTo(o.lat,o.lon,s.lat,s.lon), d=distance(o.lat,o.lon,s.lat,s.lon);
 await T.preload([[o.lat,o.lon],[s.lat,s.lon]]);
 const g0=T.elev(o.lat,o.lon), gs=T.elev(s.lat,s.lon);
 console.log('ground at observer',g0.toFixed(1),'summit DEM',gs.toFixed(0),'dist km',(d/1000).toFixed(2),'az',az.toFixed(2));
 const h0=g0+2, el=Math.atan2(gs-drop(d)-h0,d)*R2D;
 console.log('expected elevation angle to summit',el.toFixed(3));
 for(const de of [-0.05,-0.3,-1.0]){
  const t=Date.now();const r=await castRay(T,{lat:o.lat,lon:o.lon,eyeH:2,az,el:el+de,maxD:150000});
  console.log('el',(el+de).toFixed(3),'hit',r.hit&&[(r.hit.d/1000).toFixed(2)+'km',r.hit.lat.toFixed(4),r.hit.lon.toFixed(4),r.hit.ground.toFixed(0)+'m'],'tiles',n,'ms',Date.now()-t,'profile',r.profile.length);
 }
 // orientation sanity: upright portrait facing north
 const chk=(a,b,g,v)=>azEl(mulMV(rotMat(a,b,g),v));
 console.log('upright north',chk(0,90,0,[0,0,-1]),'alpha90',chk(90,90,0,[0,0,-1]),'tilt up 10',chk(0,100,0,[0,0,-1]));
 console.log('tap right edge',chk(0,90,0,screenRay(1,0,1,0)),'landscape90 screen-up',chk(0,90,0,screenRay(0,1,1,90)));
})();
