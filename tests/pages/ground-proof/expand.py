import re
s=open('proof.tpl').read()
c=re.search(r"const common = /\* wgsl \*/ `\n(.*?)`;\n",s,re.S); u=re.search(r"const uniforms = '(.*?)';\n",s)
s=s.replace(c.group(0),'').replace(u.group(0),'').replace('${common}',c.group(1)).replace('${uniforms}',u.group(1))
open('proof.ts','w').write(s)
