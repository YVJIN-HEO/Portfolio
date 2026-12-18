import * as THREE from 'three';

const V=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z);
const Y=()=>V(0,1,0);
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const mix=(a,b,t)=>a+(b-a)*t;
const pose=(yaw,pitch)=>new THREE.Quaternion().setFromAxisAngle(Y(),yaw)
  .multiply(new THREE.Quaternion().setFromAxisAngle(V(1),-pitch));
const points=box=>{
  const result=[];
  for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])
    for(const z of [box.min.z,box.max.z])result.push(V(x,y,z));
  return result;
};
const forward=q=>V(0,0,1).applyQuaternion(q);
const newPose=(center,rotation,distance,fov=32)=>({center,rotation,distance,fov});

export class EquipmentCamera {
  constructor(camera, viewport) {
    this.camera = camera;
    this.viewport = viewport;
    this.motion = null;
  }

  frameBox(box, yaw = 0, pitch = 0, margin = 1.14, fov = 32) {
    return this.fit(points(box), pose(yaw, pitch), margin, fov);
  }

  moveTo(target, start, duration = 570) {
    if (this.pose && duration > 0) {
      this.motion = { from: this.pose, to: target, start, duration };
    } else {
      this.motion = null;
      this.pose = target;
    }
    this.viewport.dataset.moving = String(!!this.motion);
    this.updatePose(start);
  }

  fit(corners,q,margin=1.14,fov=32,centerOverride){
    const middle=centerOverride||new THREE.Box3().setFromPoints(corners).getCenter(V());
    const inverse=q.clone().invert();
    const h=Math.tan(fov*Math.PI/360);
    let dist=.05;
    for(const corner of corners){
      const p=corner.clone().sub(middle).applyQuaternion(inverse);
      dist=Math.max(dist,p.z+margin*Math.max(Math.abs(p.x)/(h*this.camera.aspect),Math.abs(p.y)/h));
    }
    return newPose(middle,q,dist,fov);
  }

  updatePose(now){
    if(this.motion){
      const {from,to,start,duration}=this.motion;
      const t=clamp((now-start)/duration,0,1);
      const f=t*t*(3-2*t);
      this.motion.progress=f;
      // Interpolate the look-at point and view scale as a single cancellable move.
      const ratio=to.distance/from.distance;
      const easeScale=Math.abs(ratio-1)<.001?f:1-(1-f)/(1-f+f/Math.sqrt(ratio));
      const aim=from.center.clone().lerp(to.center,easeScale);
      this.pose=newPose(aim,from.rotation.clone().slerp(to.rotation,f),
        from.distance*Math.pow(ratio,f),mix(from.fov,to.fov,f));
      if(t>=1){
        this.motion=null;
        this.pose=to;
        this.viewport.dataset.moving="false";
      }
    }
    const {center,rotation,distance,fov}=this.pose;
    this.camera.position.copy(center).addScaledVector(forward(rotation),distance);
    this.camera.quaternion.copy(rotation);
    this.camera.fov=fov;
    this.camera.near=Math.max(.00035,distance*.0005);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }
}
