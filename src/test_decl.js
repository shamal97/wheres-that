const fs=require('fs');eval(fs.readFileSync('/tmp/work/app/core.js','utf8')+';globalThis.declination=declination');
const rows=fs.readFileSync('/tmp/dl/geo/package/test/values.csv','utf8').trim().split('\n').slice(1).map(r=>r.split(',').map(Number));
let worst=0;for(const [date,alt,lat,lon,x,y,z,h,f,i,d] of rows){const e=Math.abs(declination(lat,lon,alt,date)-d);if(date>=2025)worst=Math.max(worst,e);}
console.log('rows',rows.length,'worst |err| deg (|lat|<85):',worst.toFixed(3));
