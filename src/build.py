import re
s=open('app/shell.html').read()
core=open('app/core.js').read()
app=open('app/app.js').read()
s=s.replace('/*CORE*/',core)
s=s.replace('<script src="app.js"></script>','<script>\n'+app+'</script>')
open('dist/index.html','w').write(s)
print(len(s))
