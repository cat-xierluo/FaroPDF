#!/usr/bin/env python3
"""#171 research-only, deterministic streaming mixed scan/text PDF. No real files or imports beyond Python stdlib."""
import argparse,hashlib,json,platform,shutil,tempfile,zlib
from pathlib import Path
GENERATOR='faro171-mixed-raster-v1';SEED=20270102;W,H=800,1000
# Decimal MB, one document at a time. Targets, page counts fixed after smoke calibration.
PROFILES={'smoke':(4,None),'mixed20':(40,20_000_000),'mixed80':(160,80_000_000),'mixed200':(400,200_000_000)}
LUT=bytes(218+(i&31) for i in range(256))
def raster(page):
    # Deterministic, visibly nonblank, synthetic paper texture and repeated line-like marks.
    noise=hashlib.shake_256(f'{GENERATOR}:{SEED}:{page}'.encode()).digest(W*H)
    pixels=bytearray(noise.translate(LUT)); del noise
    for row in range(90,H-70,42):
        length=330+((page*127+row*7)%330)
        for y in range(row,row+6):
            start=y*W+70;pixels[start:start+length]=bytes([38+((page+y)%38)])*length
        for y in range(row+10,row+13):
            start=y*W+90;pixels[start:start+min(length//2,240)]=bytes([85])*min(length//2,240)
    for y in range(65,70):pixels[y*W+60:y*W+W-60]=b'\x38'*(W-120)
    return zlib.compress(pixels,6)
def write_pdf(path,pages,max_bytes):
    offsets={};text_pages=[]
    with path.open('xb')as fp:
        fp.write(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
        def obj(number,data):
            offsets[number]=fp.tell();fp.write(f'{number} 0 obj\n'.encode());fp.write(data);fp.write(b'\nendobj\n')
        def stream(number,attrs,data):
            offsets[number]=fp.tell();fp.write(f'{number} 0 obj\n<< {attrs} /Length {len(data)} >>\nstream\n'.encode());fp.write(data);fp.write(b'\nendstream\nendobj\n')
        obj(1,b'<< /Type /Catalog /Pages 2 0 R >>')
        kids=' '.join(f'{4+3*i} 0 R'for i in range(pages));obj(2,f'<< /Type /Pages /Kids [{kids}] /Count {pages} >>'.encode());obj(3,b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
        for i in range(pages):
            p=i+1;page,image,content=4+3*i,5+3*i,6+3*i
            obj(page,f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 {image} 0 R >> /Font << /F1 3 0 R >> >> /Contents {content} 0 R >>'.encode())
            compressed=raster(p);stream(image,f'/Type /XObject /Subtype /Image /Width {W} /Height {H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',compressed);del compressed
            body='q 535 0 0 740 30 50 cm /Im0 Do Q\n'
            # Every fourth page incl page one has a real selectable marker; all use a painted raster.
            if i%4==0:
                text_pages.append(p);body+=f'BT /F1 14 Tf 0 g 30 814 Td (FARO PERF SYNTHETIC PAGE {p:04d}) Tj ET\n'
            stream(content,'',body.encode());
            if fp.tell()>max_bytes:raise ValueError('fixture exceeds explicit source byte cap')
        start=fp.tell();count=4+3*pages;fp.write(f'xref\n0 {count}\n0000000000 65535 f \n'.encode())
        for n in range(1,count):fp.write(f'{offsets[n]:010d} 00000 n \n'.encode())
        fp.write(f'trailer\n<< /Size {count} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n'.encode())
        if fp.tell()>max_bytes:raise ValueError('fixture exceeds explicit source byte cap')
    return text_pages
def digest(path):
    h=hashlib.sha256()
    with path.open('rb')as fp:
        for part in iter(lambda:fp.read(1024*1024),b''):h.update(part)
    return h.hexdigest()
def main():
    p=argparse.ArgumentParser();p.add_argument('--profile',choices=PROFILES,default='smoke');p.add_argument('--allow-large',action='store_true');a=p.parse_args();pages,target=PROFILES[a.profile]
    if target is not None and not a.allow_large:raise SystemExit('Large fixture intentionally requires explicit --allow-large and owner resource approval')
    cap=int(target*1.12)if target else 4_000_000;temp=Path(tempfile.gettempdir());free=shutil.disk_usage(temp).free
    if free<max(16_000_000,cap*2):raise SystemExit('Insufficient isolated temporary disk budget')
    root=Path(tempfile.mkdtemp(prefix='faropdf-perf171-synthetic-'));name=f'{a.profile}.pdf';pdf=root/name
    try:
        text_pages=write_pdf(pdf,pages,cap);size=pdf.stat().st_size
        if target and not 0.88*target<=size<=cap:raise ValueError('fixture outside declared ±12% decimal MB band; do not pad or claim target')
        manifest={'generator':GENERATOR,'seed':SEED,'profile':a.profile,'filename':name,'pages':pages,'sourceBytes':size,'sha256':digest(pdf),'targetBytes':target,'bandPercent':12,'widthPx':W,'heightPx':H,'textFirstPage':True,'textPageCount':len(text_pages),'scanOnlyPageCount':pages-len(text_pages),'textMarkerFirst':'FARO PERF SYNTHETIC PAGE 0001','compression':'FlateDecode level6, real painted grayscale raster streams','pythonVersion':platform.python_version(),'zlibRuntime':zlib.ZLIB_RUNTIME_VERSION}
        (root/'manifest.json').write_text(json.dumps(manifest,sort_keys=True,indent=2)+'\n');print(root)
    except BaseException:
        shutil.rmtree(root);raise
if __name__=='__main__':main()
