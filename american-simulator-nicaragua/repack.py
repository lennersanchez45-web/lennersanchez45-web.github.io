import json,struct,io
from PIL import Image
src='/home/hatch/workspace/user/files/source_engine_vehicles_0_6f76.glb'
out='/home/hatch/workspace/american-simulator-grande/public/camiones.glb'
d=open(src,'rb').read(); ln=struct.unpack('<I',d[12:16])[0]; j=json.loads(d[20:20+ln])
off=20+ln; bln=struct.unpack('<I',d[off:off+4])[0]; bin0=d[off+8:off+8+bln]
# mesh index -> name (Object_N = mesh+2)
keep={0:'remolque',4:'caja_grande',6:'cabina_caja',7:'camion_caja',9:'cabezal',10:'bus_interior',13:'bus'}
bin_out=bytearray(); views=[]; accessors=[]; meshes=[]; mats=[]; texs=[]; imgs=[]; samplers=j.get('samplers',[])
def add_view(data,target=None):
    while len(bin_out)%4: bin_out.append(0)
    o=len(bin_out); bin_out.extend(data)
    v={'buffer':0,'byteOffset':o,'byteLength':len(data)}
    if target: v['target']=target
    views.append(v); return len(views)-1
def add_accessor(ai):
    a=dict(j['accessors'][ai]); bv=j['bufferViews'][a['bufferView']]
    cs={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4}[a['componentType']]; ts={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}[a['type']]
    start=bv.get('byteOffset',0)+a.get('byteOffset',0); data=bin0[start:start+a['count']*cs*ts]
    a['bufferView']=add_view(data,bv.get('target')); a.pop('byteOffset',None); accessors.append(a); return len(accessors)-1
mat_map={}
def add_mat(mi):
    if mi in mat_map: return mat_map[mi]
    m=json.loads(json.dumps(j['materials'][mi]))
    pbr=m.get('pbrMetallicRoughness',{})
    if 'baseColorTexture' in pbr:
        ti=pbr['baseColorTexture']['index']; tex=j['textures'][ti]; im=j['images'][tex['source']]
        bv=j['bufferViews'][im['bufferView']]; raw=bin0[bv.get('byteOffset',0):bv.get('byteOffset',0)+bv['byteLength']]
        img=Image.open(io.BytesIO(raw)).convert('RGB'); img.thumbnail((512,512))
        buf=io.BytesIO(); img.save(buf,'JPEG',quality=80)
        imgs.append({'bufferView':add_view(buf.getvalue()),'mimeType':'image/jpeg','name':im.get('name','tex')})
        texs.append({'source':len(imgs)-1,**({'sampler':tex['sampler']} if 'sampler' in tex else {})})
        pbr['baseColorTexture']['index']=len(texs)-1
    m['pbrMetallicRoughness']=pbr; mats.append(m); mat_map[mi]=len(mats)-1; return mat_map[mi]
nodes=[]
for mi,name in keep.items():
    prims=[]
    for pr in j['meshes'][mi]['primitives']:
        prims.append({'attributes':{k:add_accessor(v) for k,v in pr['attributes'].items()},'indices':add_accessor(pr['indices']),'material':add_mat(pr['material'])})
    meshes.append({'name':name,'primitives':prims}); nodes.append({'name':name,'mesh':len(meshes)-1})
g={'asset':{'version':'2.0','generator':'Arenita repack','extras':j['asset'].get('extras',{})},'scene':0,'scenes':[{'nodes':list(range(len(nodes)))}],'nodes':nodes,'meshes':meshes,'materials':mats,'textures':texs,'images':imgs,'samplers':samplers,'accessors':accessors,'bufferViews':views,'buffers':[{'byteLength':len(bin_out)}]}
js=json.dumps(g,separators=(',',':')).encode(); js+=b' '*((4-len(js)%4)%4)
while len(bin_out)%4: bin_out.append(0)
with open(out,'wb') as f:
    f.write(struct.pack('<III',0x46546C67,2,12+8+len(js)+8+len(bin_out)))
    f.write(struct.pack('<II',len(js),0x4E4F534A)); f.write(js)
    f.write(struct.pack('<II',len(bin_out),0x004E4942)); f.write(bin_out)
print(out,len(bin_out))
