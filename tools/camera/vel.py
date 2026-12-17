# per mode: angular speed of the view (deg/s), accel, eye speed; ignoring cuts. Finds jerk.
import json,sys,numpy as np
d=json.load(open(sys.argv[1])); fps=float(sys.argv[2]) if len(sys.argv)>2 else 30
for n,v in sorted(d.items()):
    R=v["rows"]
    if not R: print(n,v["errors"]); continue
    T=np.array([r[0] for r in R]); E=np.array([r[10] for r in R]); F=np.array([r[11] for r in R]); U=np.array([r[12] for r in R]); cut=np.array([r[9] for r in R]); fo=np.array([r[13] for r in R]); D=np.array([r[3] for r in R])
    ang=lambda A: np.degrees(2*np.arcsin(np.clip(np.linalg.norm(np.diff(A,axis=0),axis=1)/2,0,1)))*fps
    w=ang(F); wu=ang(U); sp=np.linalg.norm(np.diff(E,axis=0),axis=1)*fps; zf=np.abs(np.diff(np.log(fo)))*fps
    ok=cut[1:]==0; ok[:2]=False
    wt=np.maximum(w,wu); acc=np.abs(np.diff(wt))*fps; okk=ok[1:]&ok[:-1]; aa=np.where(okk,acc,0)
    jt=np.argsort(-aa)[:4]; w2=np.where(ok,wt,0)
    print(f"{n:22} view deg/s med {np.median(wt[ok]):5.0f} p95 {np.percentile(wt[ok],95):5.0f} max {w2.max():5.0f}@{T[1:][w2.argmax()]:.1f} | acc p95 {np.percentile(aa,95):6.0f} max {aa.max():6.0f}@{T[2:][aa.argmax()]:.1f} | eye/s med {np.median(sp[ok]):5.0f} max {np.where(ok,sp,0).max():6.0f}@{T[1:][np.where(ok,sp,0).argmax()]:.1f} | zoom/s max {np.where(ok,zf,0).max():.2f} | loD {wt[ok&(D[1:]<.05)].mean() if (ok&(D[1:]<.05)).any() else -1:.1f} cuts {cut.sum()} {v['errors']}")
    L=np.array([r[1] for r in R]); q=np.array([ (L[max(0,i-int(fps)):i+1]<.015).all() for i in range(1,len(R))])&ok
    if q.any(): print(" "*22,f"silent {q.sum()/fps:.0f}s: view max {wt[q].max():.2f} deg/s, eye max {sp[q].max():.2f}/s")
