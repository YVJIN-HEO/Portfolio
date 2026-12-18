
"use strict";
(() => {
  const V=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z);
  const Y=()=>V(0,1,0);
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const mix=(a,b,t)=>a+(b-a)*t;
  const keyOf=route=>route.slice(0,3).join("/");
  const pose=(yaw,pitch)=>new THREE.Quaternion().setFromAxisAngle(Y(),yaw)
    .multiply(new THREE.Quaternion().setFromAxisAngle(V(1),-pitch));
  const points=box=>{
    const result=[];
    for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])
      for(const z of [box.min.z,box.max.z])result.push(V(x,y,z));
    return result;
  };
  const forward=q=>V(0,0,1).applyQuaternion(q);
  const horizontal=q=>V(1,0,0).applyQuaternion(q);
  const vertical=q=>Y().applyQuaternion(q);
  const newPose=(center,rotation,distance,fov=32)=>({center,rotation,distance,fov});
  const base64Bytes=raw=>{
    if(Uint8Array.fromBase64)return Uint8Array.fromBase64(raw);
    const string=atob(raw), bytes=new Uint8Array(string.length);
    for(let i=0;i<string.length;i++)bytes[i]=string.charCodeAt(i);
    return bytes;
  };

  class StudioScene {
    constructor(viewport,labels,data,layout,select,onFailure){
      this.viewport=viewport;
      this.labels=labels;
      this.data=data;

      this.source=layout;
      this.layout={...layout,rooms:{...layout.rooms}};
      this.compact=true;
      this.dims=new Map();
      this.contacts=[];
      this.eyeWalls=[];
      this.lastItems=new Map();
      this.select=select;
      this.reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
      this.renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,powerPreference:"high-performance"});
      this.renderer.outputColorSpace=THREE.SRGBColorSpace;
      this.scene=new THREE.Scene();
      this.camera=new THREE.PerspectiveCamera(32,1,.003,550);
      this.rays=new THREE.Raycaster();
      this.meshes=[];
      this.plates=new Map();
      this.rooms=new Map();
      this.routes=new Map();
      this.cache=new Map();
      this.drawings=new Map();
      this.pointer=new Map();
      this.route=[];
      this.frame=this.frame.bind(this);
      this.light();
      this.canvas=this.renderer.domElement;
      viewport.prepend(this.canvas);
      this.canvas.setAttribute("aria-label","스튜디오 3D 모형");
      this.bind();
      this.resize();
      this.observer=new ResizeObserver(()=>this.resize());
      this.observer.observe(viewport);
      const bytes=window.StudioGLB;
      const loader=new THREE.GLTFLoader();
      loader.parse(bytes.buffer,"",gltf=>{
        if(this.destroyed)return;
        this.layout.fixtures.forEach((item,index)=>{
          if (!item.generated) return;
          const location=this.layout.rooms[item.room];
          const surface=new THREE.Mesh(new THREE.BoxGeometry(item.w,item.h,item.d),
            new THREE.MeshStandardMaterial({color:item.color,roughness:.86,name:'Surface '+item.color}));
          surface.position.set(location.x+item.x,item.y,location.z+item.z);
          surface.userData={route:item.room,kind:item.kind,room_id:item.room,fixture:true,fixture_index:index};
          gltf.scene.add(surface);
        });

        this.install(gltf.scene);
        this.setRoute(this.route,true);
        viewport.dataset.glb="ready";
      },onFailure);
    }

    light(){
      this.scene.add(new THREE.HemisphereLight(0xf8fcff,0xd1cede,1.92));
      const key=new THREE.DirectionalLight(0xfff6e5,2.04);
      key.position.set(-8,18,10);
      this.scene.add(key);
      const fill=new THREE.DirectionalLight(0xe3edff,.72);
      fill.position.set(11,6,-10);
      this.scene.add(fill);
    }
    install(root){
      this.root=root;
      this.scene.add(root);
      this.act=root.children.filter(o=>o.userData.room_id==="ACT").map(o=>[o,o.position.clone()]);
      root.updateMatrixWorld(true);
      root.traverse(mesh=>{
        if(!mesh.isMesh)return;
        let owner=mesh;
        while(owner && !owner.userData.route)owner=owner.parent;
        const info=owner?.userData;
        if(!info||info.library_only||!this.layout.rooms[info.room_id]){
          mesh.visible=false;
          return;
        }
        const key=info.route,room=info.room_id;
        const box=new THREE.Box3().setFromObject(mesh);
        const record={mesh,key,room,info,box,corners:points(box),base:mesh.material};
        if(!this.routes.has(key))this.routes.set(key,[]);
        this.routes.get(key).push(record);
        this.meshes.push(record);
        mesh.userData.pickKey=key;
        if(info.kind==="floor"){
          mesh.material=mesh.material.clone();
          mesh.material.color.set(this.layout.rooms[room].tint);
          record.tint=mesh.material.color.clone();
          this.rooms.set(room,record);
        }
        if(info.is_face) {
          mesh.material=new THREE.MeshBasicMaterial({color:0xfbfaf6,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});
          this.plates.set(key,record);
        }
      });

      const faceMaterial=new THREE.MeshStandardMaterial({color:0xe9e8e1,roughness:.95});
      for(const r of this.meshes)if(r.info.kind==="wall"){
        const size=r.box.getSize(V()),middle=r.box.getCenter(V());
        if(size.y<.25)continue;
        const upper=new THREE.Mesh(new THREE.BoxGeometry(size.x,2.64,size.z),faceMaterial);
        upper.position.set(middle.x,r.box.max.y+1.32,middle.z);
        this.scene.add(upper);this.eyeWalls.push({room:r.room,mesh:upper});
      }
      this.addFloorEdges();
      this.contactShadows();
      this.loaded=true;
      this.arrange(this.compact);
    }
    destroy(){
      this.destroyed=true;
      this.canvas.hidden=true;
      this.observer.disconnect();
      if(this.raf)cancelAnimationFrame(this.raf);
      this.renderer.dispose();
    }
    arrange(compact){
      this.compact=compact;
      if(!this.loaded)return;
      this.layout.rooms=window.studioDisplayRooms(this.source.rooms,compact);
      const a=this.source.rooms.ACT,b=this.layout.rooms.ACT;
      const delta=V(b.x-a.x,0,b.z-a.z);
      for(const [o,origin] of this.act)o.position.copy(origin).add(delta);
      const floor=this.rooms.get("ACT");
      const old=floor.box.getCenter(V());
      this.root.updateMatrixWorld(true);
      for(const r of this.meshes)if(r.room==="ACT"){
        r.box.setFromObject(r.mesh);r.corners=points(r.box);
      }
      const shift=floor.box.getCenter(V()).sub(old);
      floor.shadow.position.add(shift);
      floor.edge.position.add(shift);
      for(const o of this.contacts)if(o.room==="ACT")o.plane.position.add(shift);
      for(const o of this.eyeWalls)if(o.room==="ACT")o.mesh.position.add(shift);
      this.makeLabels();
      this.fly(this.route,true);
    }
    contactShadows(){
      const L=this.layout;
      for(const [id,r] of Object.entries(L.rooms)){
        const surfaces=L.fixtures.filter(f=>f.room===id&&["desk","floor","stage","shelf"].includes(f.kind));
        const objects=[...L.fixtures.filter(f=>f.room===id&&f.kind!=="floor"),
          ...Object.entries(L.items).filter(([k])=>k.startsWith(id+"/")).map(([,s])=>s)];
        for(const base of surfaces){
          const swap=Math.abs(Math.sin(base.yaw||0))>.99;
          const w=swap?base.d:base.w,d=swap?base.w:base.d,level=base.y+base.h/2;
          const scale=Math.min(220,830/Math.max(w,d)),canvas=document.createElement("canvas");
          canvas.width=Math.ceil(w*scale);canvas.height=Math.ceil(d*scale);
          const ctx=canvas.getContext("2d");
          ctx.scale(scale,scale);
          ctx.translate(w/2-base.x,d/2-base.z);
          for(const s of objects){
            const height=s.y-s.h/2-level;
            if(s===base||height<-.025||height>1.8)continue;
            ctx.save();ctx.translate(s.x+.11*height,s.z-.05*height);
            ctx.rotate(-s.yaw||0);
            const blur=.035+height*.32+Math.min(s.h,1)*.072;
            ctx.filter="blur("+Math.max(1,blur*scale)+"px)";
            ctx.fillStyle="rgba(13,26,45,"+(.40/(1+height*2.1))+")";
            ctx.fillRect(-s.w/2,-s.d/2,s.w,s.d);
            ctx.restore();
          }
          const mat=new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(canvas),transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-.5});
          const plane=new THREE.Mesh(new THREE.PlaneGeometry(w,d),mat);
          plane.rotation.x=-Math.PI/2;
          plane.position.set(r.x+base.x,level+.001,r.z+base.z);
          this.scene.add(plane);
          this.contacts.push({plane,room:id,base});
        }
      }
    }
    addFloorEdges(){
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=256;
      const ctx=canvas.getContext("2d");
      ctx.shadowColor="rgba(20,36,61,.39)";
      ctx.shadowBlur=14;
      ctx.shadowOffsetY=5;
      ctx.fillRect(26,26,204,204);
      const shadow=new THREE.CanvasTexture(canvas);
      for(const [id,room] of Object.entries(this.layout.rooms)){
        const record=this.rooms.get(id);
        if(!record)continue;
        const base=new THREE.Mesh(new THREE.PlaneGeometry(room.w*1.25,room.d*1.25),
          new THREE.MeshBasicMaterial({map:shadow,transparent:true,depthWrite:false,opacity:.42}));
        base.rotation.x=-Math.PI/2;
        base.position.set(room.x,-.19,room.z);
        this.scene.add(base);
        const edge=new THREE.Group();
        for(const sign of [-1,1]){
          for(const dir of ["x","z"]){
            const a=dir==="x",width=.055;
            const beam=new THREE.Mesh(new THREE.BoxGeometry(a?room.w:width,.07,a?width:room.d),
              new THREE.MeshBasicMaterial({color:0x2155d8}));
            beam.position.set(room.x+(a?0:sign*room.w/2),.035,room.z+(a?sign*room.d/2:0));
            edge.add(beam);
          }
        }
        record.edge=edge;
        this.scene.add(edge);
        record.shadow=base;
      }
    }
    highlight(key){
      this.hover=key;
      for(const [id,room] of this.rooms){
        const chosen=this.route[0]===id;
        const pointed=key===id;
        const color=(room.standard||room.mesh.material).color;
        color.copy(room.tint);
        if(chosen||pointed)color.lerp(new THREE.Color(chosen?0x8bb2f4:0xfdfdff),chosen?.42:.35);
        room.edge.visible=chosen||pointed;
        for(const beam of room.edge.children)beam.material.color.set(chosen?0x2155d8:0x6289c0);
      }
      this.labels.querySelectorAll("button").forEach(el=>el.classList.toggle("hovered",el.dataset.target===key));
      this.requestFrame();
    }
    world(room,spec) {
      const r=this.layout.rooms[room];
      return V(r.x+spec.x,spec.y||0,r.z+spec.z);
    }
    faceInfo(path){
      const key=keyOf(path), spec=this.layout.items[key];
      if(!spec)return null;
      const q=pose(spec.yaw||0,spec.top?Math.PI/2:0);
      const center=this.world(path[0],spec).addScaledVector(forward(q),(spec.top?spec.h:spec.d)/2);
      const a=this.data.assets[spec.asset];
      const drawing=this.drawings.get(key);
      const vb=drawing?.viewBox||a.viewBox;
      const ratio=vb[2]/vb[3];
      const width=Math.min(spec.w,(spec.top?spec.d:spec.h)*ratio);
      return {center,q,width,height:width/ratio,asset:a};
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
    relativeCorners(room,spec){
      const q=pose(spec.yaw||0,0);
      return points(new THREE.Box3(V(-spec.w/2,-spec.h/2,-spec.d/2),V(spec.w/2,spec.h/2,spec.d/2)))
        .map(v=>v.applyQuaternion(q).add(this.world(room,spec)));
    }
    defaultPose(){
      const [id,zone,item,part]=this.route;
      const room=this.layout.rooms[id];
      const narrow=this.camera.aspect<1;
      if(!room){
        const bounds=Object.values(this.layout.rooms).flatMap(r=>points(new THREE.Box3(
          V(r.x-r.w/2,-.2,r.z-r.d/2),V(r.x+r.w/2,2.35,r.z+r.d/2))));
        const q=this.compact?pose(narrow?-.06:-.29,narrow?1.03:.83):pose(narrow?.02:-.42,narrow?1.02:.73);
        return this.fit(bounds,q,narrow?1.13:1.09,21);
      }
      if(this.eye){
        const eye=this.world(id,{x:room.eye[0],y:room.eye[1],z:room.eye[2]});
        const target=V(...room.look).add(V(room.x,0,room.z));
        const direction=eye.clone().sub(target).normalize();
        const rot=pose(Math.atan2(direction.x,direction.z),Math.asin(direction.y));
        return newPose(eye.clone().addScaledVector(direction,-1),rot,1,68);
      }
      const face=this.faceInfo(this.route);
      if(item&&face){
        const {center,q,width,height,asset}=face;
        const partDef=asset.parts.find(p=>p.id===part);
        let w=width,h=height;
        if(partDef){
          const [x,y,cw,ch]=partDef.normalized;
          center.addScaledVector(horizontal(q),width*(x+cw/2-.5));
          center.addScaledVector(vertical(q),height*(.5-y-ch/2));
          w=width*Math.max(.23,cw*2.1);
          h=height*Math.max(.34,ch*2.25);
        }
        const distance=Math.max(w/this.camera.aspect,h)*(narrow?1.16:1.17)/(2*Math.tan(14*Math.PI/180));
        return newPose(center,q,distance,28);
      }
      const spec=this.layout.zones[[id,zone].join("/")];
      if(zone&&spec&&!spec.reference) {
        const front=["rack","wall","display"].includes(spec.kind);
        const pitch=spec.top?1.09:front?0:.48;
        const q=pose(spec.yaw||0,pitch);
        const corners=this.relativeCorners(id,spec);
        const center=this.world(id,spec);
        if(spec.kind==="display"){
          const display=[...corners];
          for(const m of this.meshes){
            if(m.room===id&&(m.key===id+"/"+zone||m.key.startsWith(id+"/"+zone+"/")||
              (zone==="m45-preview-verified"&&m.info.kind==="canon-cr-n100")))display.push(...m.corners);
          }
          return this.fit(display,q,1.14,20);
        }
        if(front){
          center.addScaledVector(forward(q),spec.d/2);
          const height=spec.h;
          const distance=Math.max(spec.w/this.camera.aspect,height)*1.15/(2*Math.tan(11*Math.PI/180));
          return newPose(center,q,distance,22);
        }
        for(const [key,node] of Object.entries(this.layout.items)){
          if(key.startsWith(id+"/"+zone+"/"))corners.push(...this.relativeCorners(id,node));
        }
        return this.fit(corners,q,1.13,28);
      }
      const q=pose(({M1:.33,M2:-.52,M4:-.38,M5:-.38,LED:.48,ACT:.48})[id]??.44, 1.03);
      return this.fit(points(new THREE.Box3(V(room.x-room.w/2,0,room.z-room.d/2),
        V(room.x+room.w/2,2.3,room.z+room.d/2))),q,narrow?1.14:1.13,32);
    }
    setRoute(path,instant=false){
      this.previousView=this.route;
      this.previouslyHidden=new Set(this.meshes.filter(r=>!r.mesh.visible&&r.room===this.route[0]&&!r.info.overlay_only));
      this.route=path.slice();
      if(path[2]&&this.layout.items[keyOf(path)])this.lastItems.set(path[0],keyOf(path));
      this.eye=false;
      this.pointer.clear();
      this.viewport.dataset.stage=["overview","room","placement","item","part"][path.length];
      this.viewport.toggleAttribute("data-reference",!!(path[2]&&!this.layout.items[keyOf(path)]));
      this.viewport.removeAttribute("data-eye");

      this.highlight("");
      this.makeLabels();
      this.fly(path,instant);
      if(path[0])this.loadFaces(path[0]);
    }
    fly(route,snap=false){
      const target=this.defaultPose();
      this.basePose=target;
      this.motion=null;
      if(!this.pose||snap||this.reducedMotion.matches||!this.loaded){
        this.pose=target;
      }else{
        this.motion={from:this.pose,to:target,start:performance.now(),duration:route.length>1?570:750};
      }
      this.viewport.dataset.moving=String(!!this.motion);
      this.requestFrame();
    }
    eyeMode(on){
      if(this.route.length!==1||!this.layout.rooms[this.route[0]])return;
      this.eye=on;
      this.viewport.toggleAttribute("data-eye",on);
      this.fly(this.route);
    }
    updatePose(now){
      if(this.motion){
        const {from,to,start,duration}=this.motion;
        const t=clamp((now-start)/duration,0,1);
        const f=t*t*(3-2*t);
        this.motion.progress=f;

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
      const dir=forward(rotation);
      const r=this.layout.rooms[this.route[0]];
      if(r){
        const origin=this.eye&&!this.motion?this.camera.position:this.motion?this.basePose.center:center;
        this.onDirection?.(origin.x-r.x,origin.z-r.z,-Math.atan2(dir.x,dir.z)*180/Math.PI);
      }
    }
    setDrawing(path,drawing,viewBox){
      this.drawings.set(keyOf(path),{path:drawing,viewBox});
    }
    setEditorSurface(host,path){
      if(this.surface)this.surface.hidden=true;
      this.surface=host;
      this.viewport.toggleAttribute("data-editing",Boolean(host));
      this.viewport.removeAttribute("data-editor-facing");
      this.requestFrame();
    }
    loadFaces(id){
      for(const [key,plate] of this.plates){
        if(plate.room!==id||plate.assigned)continue;
        const item=this.layout.items[key];
        if(!item)continue;
        const drawing=this.data.assets[item.asset].primary;
        const saved=window.StudioDetailEditor.savedSVG?.(key.split("/"),drawing);
        if(saved)this.previewSVG(key.split("/"),saved);
        else if(!plate.info.overlay_only)this.texture(key,drawing,window.StudioSceneTextures[drawing],false);
      }
    }
    texture(key,identity,url,custom){
      const plate=this.plates.get(key);
      if(!plate||!url)return;
      plate.assigned=identity;
      const spec=this.layout.items[key];
      const plateRatio=spec.w/(spec.top?spec.d:spec.h);
      const apply=texture=>{
        if(identity!==plate.assigned)return;
        if(plate.custom&&plate.custom!==texture)plate.custom.dispose();
        plate.custom=custom?texture:null;
        plate.mesh.material.map=texture;
        plate.mesh.material.needsUpdate=true;
        this.requestFrame();
      };
      const cacheKey=custom?identity:identity+"@"+plateRatio.toFixed(5);
      if(!custom&&this.cache.has(cacheKey)){
        this.cache.get(cacheKey).then(apply);
        return;
      }
      const result=new Promise((resolve,reject)=>{
        const image=new Image();
        image.onload=()=>{
          const canvas=document.createElement("canvas");
          const size=custom?1664:1024;
          canvas.width=Math.max(1,Math.round(Math.min(1,plateRatio)*size));
          canvas.height=Math.max(1,Math.round(Math.min(1,1/plateRatio)*size));
          const ctx=canvas.getContext("2d");
          ctx.fillStyle="#faf9f5";
          ctx.fillRect(0,0,canvas.width,canvas.height);
          const scale=Math.min(canvas.width/image.width,canvas.height/image.height);
          const w=image.width*scale,h=image.height*scale;
          ctx.drawImage(image,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
          const texture=new THREE.CanvasTexture(canvas);
          texture.flipY=false;
          texture.colorSpace=THREE.SRGBColorSpace;
          texture.anisotropy=4;
          resolve(texture);
        };
        image.onerror=reject;
        image.src=url;
      });
      if(!custom)this.cache.set(cacheKey,result);
      result.then(texture=>{
        if(custom&&identity!==plate.assigned)texture.dispose();
        else apply(texture);
      }).catch(()=>{plate.assigned=null;});
    }
    previewSVG(path,svg){
      const key=keyOf(path);
      const plate=this.plates.get(key);
      if(!plate)return;
      clearTimeout(plate.timer);
      plate.timer=setTimeout(()=>{
        plate.edited=window.StudioDetailEditor.edited(path);
        this.texture(key,Symbol(key),"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg),true);
      },65);
    }
    refreshEdits(){
      for(const plate of this.plates.values())plate.assigned=null;
      this.loadFaces(this.route[0]);
    }
    project(vector){
      const p=vector.clone().project(this.camera);
      return {x:(p.x+1)*this.width/2,y:(1-p.y)*this.height/2,z:p.z};
    }
    updateSurface(){
      this.facing=false;
      if(!this.surface)return;
      const face=this.faceInfo(this.route);
      const host=this.surface;
      const aligned=!this.motion&&(!face||this.pose.rotation.angleTo(face.q)<.00005);
      this.viewport.toggleAttribute("data-editor-facing",aligned);
      host.hidden=!aligned;
      this.facing=aligned;
      if(!aligned)return;
      if(!face){
        host.setAttribute("data-fallback","");
        const part=this.data.assets[this.data.placements[this.route[1]].items.find(i=>i.id===this.route[2]).asset].parts.find(p=>p.id===this.route[3]);
        const [x,y,w,h]=part?.normalized||[0,0,1,1];
        const zoom=part?Math.min(3,1/Math.max(w,h)/2):1;
        const vb=this.drawings.get(keyOf(this.route)).viewBox;
        const width=Math.min(this.width*.9,this.height*.86*vb[2]/vb[3]);
        host.style.setProperty("--preview-w",width+"px");
        host.style.setProperty("--preview-h",width*vb[3]/vb[2]+"px");
        host.style.transformOrigin="center";
        host.style.transform="scale("+zoom+") translate("+((.5-x-w/2)*100)+"%,"+((.5-y-h/2)*100)+"%)";
        return;
      }
      host.removeAttribute("data-fallback");
      const c=this.project(face.center), px=this.project(face.center.clone().addScaledVector(horizontal(face.q),face.width/2));
      const width=Math.abs(px.x-c.x)*2, height=width*face.height/face.width;
      Object.assign(host.style,{transform:"",left:(c.x-width/2)+"px",top:(c.y-height/2)+"px",
        width:width+"px",height:height+"px"});
    }
    rect(corners) {
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,min=Infinity,max=-Infinity;
      for(const p of corners){
        const {x,y,z}=this.project(p);
        if(z>1||z< -1)continue;
        left=Math.min(x,left);right=Math.max(x,right);top=Math.min(y,top);bottom=Math.max(y,bottom);
        min=Math.min(z,min);max=Math.max(z,max);
      }
      return {left,top,right,bottom,min,max};
    }
    dim(base){
      if(!this.dims.has(base)){
        const color=base.color.clone().lerp(new THREE.Color(0xeff2f6),.85);
        this.dims.set(base,new THREE.MeshBasicMaterial({color}));
      }
      return this.dims.get(base);
    }
    visibility(){
      const [id,zone,item]=this.route;
      const target=keyOf(this.route);
      const sceneOnly=!this.layout.rooms[id]&&id;
      const reference=!!(item&&!this.layout.items[target]);
      const group=this.layout.zones[id+"/"+zone];
      const focused=zone&&group&&!group.reference&&!reference;
      const active=focused&&(item?this.layout.items[target]:group);
      const goal=active&&this.rect(this.relativeCorners(id,active));
      const sameRoom=this.previousView?.[0]===id;
      const sameZone=sameRoom&&this.previousView?.[1]===zone;
      const t=this.motion?.progress??1;
      const close=focused&&(!this.motion||sameZone||t>.53||this.pose.distance<this.basePose.distance*1.42);
      const retaining=this.motion&&sameRoom&&this.previousView[1]&&(sameZone||t<.43);
      const frontRack=group?.kind==="rack"&&(!item||!active?.top)&&
        forward(this.pose.rotation).dot(forward(pose(group.yaw,0)))>.72;
      this.picks=[];
      const watching=!!this.layout.rooms[id];
      const context=watching&&!close&&!this.eye;
      const direction=forward(this.pose.rotation);
      const loc=this.layout.rooms[id];
      const hideGroups=new Set();
      const intersects=b=>b.min<=goal.max&&b.right>goal.left-3&&b.left<goal.right+3&&b.bottom>goal.top-3&&b.top<goal.bottom+3;
      if(close){
        for(const r of this.meshes){
          if(r.room!==id||!r.key.startsWith(id+"/")||r.key===target||r.key.startsWith(target+"/")||r.info.overlay_only)continue;
          const groupId=r.key.split("/").slice(0,2).join("/");
          if(groupId===id+"/"+zone)continue;
          if(intersects(this.rect(r.corners)))hideGroups.add(groupId);
        }
      }
      for(const w of this.eyeWalls)w.mesh.visible=w.room===id&&this.eye&&t>.96;
      for(const shadow of this.contacts){
        shadow.plane.visible=(!watching||shadow.room===id)&&!reference&&!sceneOnly&&(!close||shadow.base.zone===id+"/"+zone);
      }
      for(const r of this.meshes){
        const {mesh,key,room,info,corners}=r;
        const mine=key===target||key.startsWith(target+"/");
        const selected=room===id;
        const architectural=info.kind==="floor"||info.kind==="wall";
        let shown=!sceneOnly&&!reference;
        if(!selected && (info.is_relief||info.is_face||info.role==="detail"))shown=false;
        if(info.overlay_only)shown=false;
        if(this.eye&&!selected&&!this.motion)shown=false;
        if(close&&!selected)shown=false;
        if(context&&selected&&info.kind==="glass")shown=false;
        if(context&&selected&&info.kind==="wall"){
          const middle=r.box.getCenter(V());
          const dims=r.box.getSize(V());
          if(dims.y<1.6&&(dims.x>dims.z?(middle.z-loc.z)*direction.z:(middle.x-loc.x)*direction.x)>.18)shown=false;
        }
        const prior=retaining&&this.previouslyHidden.has(r)&&!mine&&(!sameZone||!key.startsWith(id+"/"+zone));
        if(prior)shown=false;
        const onTop=zone==="m45-preview-verified"&&selected&&info.kind==="canon-cr-n100";
        const support=onTop||close&&frontRack&&(key===id+"/"+zone||key.startsWith(id+"/"+zone+"/"));
        const groupId=key.split("/").slice(0,2).join("/");
        if(shown&&close&&hideGroups.has(groupId)){

          const remote=key!==groupId&&this.layout.items[key]&&this.layout.zones[groupId]&&
            this.world(id,this.layout.items[key]).distanceTo(this.world(id,this.layout.zones[groupId]))>this.layout.zones[groupId].w*.6;
          if(!remote&&!onTop)shown=false;
        }

        if(shown&&close&&!mine&&!support&&info.kind!=="floor"){
          const b=this.rect(corners);
          if(intersects(b))shown=false;
        }
        if(shown&&close&&item&&mine&&this.facing){
          if(info.is_relief||info.is_face||this.plates.get(target)?.info.overlay_only)shown=false;
        }
        if(close&&item&&mine&&info.is_face&&!this.facing&&info.overlay_only&&r.custom&&!this.motion){
          const cosine=direction.dot(forward(this.faceInfo(this.route).q));
          shown=cosine>.45&&r.edited;
        }
        if(architectural&&info.kind==="floor") {
          r.shadow.visible=shown&&!close;
          r.edge.visible=shown&&!close&&(selected||this.hover===room);
        }
        if(info.is_relief&&this.plates.get(key)?.custom&&this.plates.get(key)?.edited)shown=false;
        if(!r.standard)r.standard=mesh.material;
        mesh.material=(context&&!selected)?this.dim(r.standard):r.standard;
        mesh.visible=!!shown;
        if(shown&&(this.route.length===0||(selected&&key!==id))&&!this.route[2])this.picks.push(mesh);
      }
      if(this.canvas.hidden!==Boolean(reference||sceneOnly))this.canvas.hidden=Boolean(reference||sceneOnly);
    }
    cast(x,y){
      this.rays.setFromCamera(new THREE.Vector2(x/this.width*2-1,1-y/this.height*2),this.camera);
      const hit=this.rays.intersectObjects(this.picks,false)[0];
      if(!hit)return "";
      const key=hit.object.userData.pickKey;
      if(!this.route.length)return key.split("/")[0];
      if(this.route.length===1&&key.split("/").length===3){
        const [room,zone]=key.split("/");
        if(this.layout.zones[room+"/"+zone]?.kind==="rack")return room+"/"+zone;
      }
      return key;
    }
    displayName(key){
      const [id,zone,item]=key.split("/");
      const group=this.data.placements[zone];
      if(item)return group.items.find(x=>x.id===item)?.title;
      if(zone)return group?.title;
      return this.layout.rooms[id]?.title;
    }
    makeLabels(){
      this.labels.replaceChildren();
      this.tags=[];
      const [id,zone]=this.route;
      if(this.route[2]||(id&&!this.layout.rooms[id]))return;
      const tagGroup=this.layout.zones[id+"/"+zone];
      const keys=zone?Object.keys(this.layout.items).filter(k=>k.startsWith(id+"/"+zone+"/")&&
        tagGroup?.kind==="rack"&&this.layout.items[k].top):id?Object.keys(this.layout.zones).filter(key=>key.startsWith(id+"/")&&!this.layout.zones[key].reference)
        :Object.keys(this.layout.rooms);
      if(id&&!zone)keys.push(id);
      const leader=document.createElementNS("http://www.w3.org/2000/svg","svg");
      this.labels.append(leader);
      for(const key of keys){
        const room=key.split("/")[0],r=this.layout.rooms[room],spec=this.layout.zones[key]||this.layout.items[key];
        const anchor=spec?this.world(room,spec):V(r.x,.24,r.z);
        const button=document.createElement("button");
        button.className="scene-label";
        button.dataset.target=key;
        button.style.setProperty("--room-ink",window.roomInks[room]);
        button.textContent=zone?({"m1-3p-module":"3P 전원 모듈","shelf-lighting-power":"조명 전원","shelf-handheld-microphone":"무선 마이크"})[key.split("/")[2]]||this.displayName(key):this.displayName(key);
        if(zone)button.setAttribute("data-shelf","");
        const recent=this.lastItems.get(id);
        if(recent?.startsWith(key+"/")&&!zone&&key!==id)button.dataset.recent="";
        if(key===id)button.dataset.active="";
        const path=document.createElementNS(leader.namespaceURI,"path");
        path.setAttribute("stroke","#68788f");path.setAttribute("fill","none");
        const node=document.createElementNS(leader.namespaceURI,"circle");
        node.setAttribute("r","3.4");node.setAttribute("fill",window.roomInks[room]);
        node.setAttribute("stroke","white");
        leader.append(path,node);
        button.onclick=()=>this.select(key.split("/"),button);
        button.onpointerenter=()=>this.onHover?.(key);
        button.onpointerleave=()=>this.onHover?.("");
        this.labels.append(button);
        this.tags.push({anchor,button,path,node,key});
      }
    }
    placeLabels(){
      if(!this.tags?.length)return;
      const positions=this.tags.map(tag=>({...tag,p:this.project(tag.anchor)}));
      const used=[{x:0,y:0,w:this.route.length?251:125,h:62},{x:this.width-63,y:this.height-145,w:63,h:145}];
      const equipment=this.route.length===1&&!this.motion?Object.entries(this.layout.items)
        .filter(([k])=>k.startsWith(this.route[0]+"/")).map(([,v])=>this.project(this.world(this.route[0],v))):[];
      const slabs=this.route.length===0?[...this.rooms.values()].map(r=>this.rect(r.corners)):[];
      const rack=this.layout.zones[this.route.join("/")];
      const caseBox=rack&&this.rect(this.relativeCorners(this.route[0],rack));
      for(const {button,p,key,path,node} of positions){
        const off=p.z>1||p.z< -1||p.x<0||p.x>this.width||p.y<0||p.y>this.height;
        const here=key===this.route[0];
        button.hidden=off||this.eye||(here&&!this.motion);
        path.style.display=node.style.display=button.hidden?"none":"";
        if(button.hidden)continue;
        const w=button.offsetWidth,h=button.offsetHeight;
        const nearLeft=p.x<this.width*.51;
        const high=p.y<this.height*.54;
        const candidates=[];

        for(const separation of [31,53,76,104,132,175]){
          for(const sign of high?[-1,1]:[1,-1]){
            for(const dx of [0,nearLeft?-1:1,nearLeft?1:-1]){
              const x=clamp(p.x-w/2+dx*(separation+w/2),6,this.width-w-6);
              const y=clamp(p.y-h/2+sign*(separation+h/2),7,this.height-h-7);
              let loss=Math.hypot(x+w/2-p.x,y+h/2-p.y);
              if(slabs.some(b=>x+w>b.left-4&&x<b.right+4&&y+h>b.top-6&&y<b.bottom+5))loss+=165;
              if(caseBox&&x+w>caseBox.left&&x<caseBox.right)loss+=450;
              for(const pt of equipment)if(x+w+13>pt.x&&x-13<pt.x&&y+h+9>pt.y&&y-9<pt.y)loss+=140;
              for(const b of used)if(x+w+6>b.x&&x-6<b.x+b.w&&y+h+6>b.y&&y-6<b.y+b.h)loss+=1200;
              for(const a of positions)if(x+w+8>a.p.x&&x-8<a.p.x&&y+h+8>a.p.y&&y-8<a.p.y)loss+=330;
              candidates.push({x,y,w,h,loss});
            }
          }
        }
        if(caseBox){
          for(const x of [caseBox.right+16,caseBox.left-16-w]){
            const y=p.y-h/2;
            if(x<5||x+w>this.width-5||y<7||y+h>this.height-5)continue;
            if(!used.some(b=>x+w+6>b.x&&x-6<b.x+b.w&&y+h+6>b.y&&y-6<b.y+b.h))candidates.push({x,y,w,h,loss:0});
          }
        }
        const best=candidates.reduce((a,b)=>a.loss<=b.loss?a:b);
        if(caseBox&&best.loss>=450){button.hidden=true;path.style.display=node.style.display="none";continue;}
        used.push(best);
        const {x,y}=best;
        button.style.transform="translate("+Math.round(x)+"px,"+Math.round(y)+"px)";
        path.setAttribute("d","M"+p.x+" "+p.y+"L"+(x+w/2)+" "+(y+h/2));
        node.setAttribute("cx",p.x);node.setAttribute("cy",p.y);
      }
    }
    cancel(){
      this.motion=null;
      this.viewport.dataset.moving="false";
    }
    rotate(dx,dy){
      const {center,distance,rotation,fov}=this.pose;
      const side=horizontal(rotation);
      const yaw=Math.atan2(-side.z,side.x)-dx*.008;
      const el=Math.asin(clamp(forward(rotation).y,-1,1));
      const pitch=clamp(el+dy*.006,this.eye?-.95:-.16,Math.PI/2);
      const q=pose(yaw,pitch);
      const aim=this.eye?this.camera.position.clone().addScaledVector(forward(q),-distance):center;
      this.pose=newPose(aim,q,distance,fov);
    }
    zoom(amount){
      this.cancel();
      const p=this.pose;
      if(this.eye)this.pose={...p,fov:clamp(p.fov*amount,33,85)};
      else this.pose={...p,distance:clamp(p.distance*amount,this.basePose.distance*(this.route.length===1?.42:.25),this.basePose.distance*3)};
      this.requestFrame();
    }
    pan(dx,dy){
      if(this.eye)return;
      const {center,rotation,distance,fov}=this.pose;
      const step=distance*2*Math.tan(fov*Math.PI/360)/this.height;
      const next=center.clone().addScaledVector(horizontal(rotation),-dx*step).addScaledVector(vertical(rotation),dy*step);
      const offset=next.sub(this.basePose.center).clampLength(0,this.basePose.distance*.35);
      this.pose={...this.pose,center:this.basePose.center.clone().add(offset)};
    }
    bind(){
      const canvas=this.canvas,tip=document.getElementById("hover-label");
      const hit=e=>this.cast(e.offsetX,e.offsetY);
      const clear=()=>{
        tip.hidden=true;
        this.onHover?.("");
        canvas.style.cursor="";
      };
      const contacts=()=>[...this.pointer.values()];
      const gap=()=>Math.hypot(contacts()[0].x-contacts()[1].x,contacts()[0].y-contacts()[1].y);
      canvas.onpointerdown=e=>{
        if(e.button>2)return;
        clear();
        canvas.setPointerCapture(e.pointerId);
        this.pointer.set(e.pointerId,{x:e.clientX,y:e.clientY,travel:0});
        if(this.pointer.size>1)for(const p of contacts())p.travel=100;
      };
      canvas.onpointermove=e=>{
        const p=this.pointer.get(e.pointerId);
        if(!p){
          if(this.motion||e.pointerType==="touch")return;
          const key=hit(e);
          const name=this.displayName(key);
          if(!name||key===this.route.join("/"))return clear();
          canvas.style.cursor="pointer";
          this.onHover?.(key);
          if(this.route.length){
            tip.hidden=false;
            tip.textContent=name;
            tip.style.left=clamp(e.offsetX+12,8,this.width-tip.offsetWidth-8)+"px";
            tip.style.top=clamp(e.offsetY-48,5,this.height-tip.offsetHeight-6)+"px";
          }
          return;
        }
        const dx=e.clientX-p.x,dy=e.clientY-p.y;
        const pinch=this.pointer.size===2&&gap();
        p.x=e.clientX;p.y=e.clientY;p.travel+=Math.hypot(dx,dy);
        if(p.travel<4)return;
        this.cancel();
        if(pinch)this.zoom(pinch/Math.max(gap(),1));
        else if(e.shiftKey||e.buttons===2||e.buttons===4)this.pan(dx,dy);
        else this.rotate(dx,dy);
        this.requestFrame();
      };
      canvas.onpointerleave=clear;
      canvas.onpointercancel=canvas.onlostpointercapture=e=>this.pointer.delete(e.pointerId);
      canvas.onpointerup=e=>{
        const p=this.pointer.get(e.pointerId);
        this.pointer.delete(e.pointerId);
        if(p&&p.travel<5&&e.button===0){
          const key=hit(e);
          if(key&&key!==this.route.join("/")&&(!this.route[1]||key.split("/").length===3))this.select(key.split("/"),canvas);
        }
      };
      canvas.oncontextmenu=e=>e.preventDefault();
      this.viewport.addEventListener("wheel",e=>{
        if(!this.pose||this.pointer.size||this.viewport.hasAttribute("data-reference"))return;
        e.preventDefault();
        this.zoom(Math.exp(clamp(e.deltaY*.0015,-.4,.4)));
      },{passive:false});
      this.viewport.addEventListener("keydown",e=>{
        if(e.target!==this.viewport)return;
        const delta={ArrowUp:[0,20],ArrowDown:[0,-20],ArrowLeft:[20,0],ArrowRight:[-20,0]}[e.key];
        if(!delta&& !["-","+","=","Home"].includes(e.key))return;
        e.preventDefault();this.cancel();
        if(delta)e.shiftKey?this.pan(...delta):this.rotate(...delta);
        else if(e.key==="Home")this.fly(this.route);
        else this.zoom(e.key==="-"?1.25:.8);
        this.requestFrame();
      });
    }
    resize(){
      const w=this.viewport.clientWidth,h=this.viewport.clientHeight;
      if(!w||!h||w===this.width&&h===this.height)return;
      this.width=w;this.height=h;
      this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));
      this.renderer.setSize(w,h,false);
      this.camera.aspect=w/h;
      if(this.pose)this.fly(this.route,true);
    }
    requestFrame(){
      if(!this.destroyed&&!this.raf)this.raf=requestAnimationFrame(this.frame);
    }
    frame(now){
      this.raf=null;
      if(this.destroyed||!this.pose)return;
      this.updatePose(now);
      this.updateSurface();
      this.visibility();
      this.placeLabels();
      if(!this.canvas.hidden)this.renderer.render(this.scene,this.camera);
      if(this.motion)this.requestFrame();
    }
  }
  window.StudioScene=StudioScene;
})();


;

(() => {
  'use strict';

  const ns = 'http://www.w3.org/2000/svg';
  const format = 'studio3d-artwork-state';
  const kinds = {selector:'단계 선택',fader:'페이더',dial:'다이얼',joystick:'조이스틱',button:'버튼',
    indicator:'표시등',display:'화면',part:'부품','gain-example':'MIC GAIN 예시'};
  const controlGroups = [
    ['gain-example','MIC GAIN 예시'], ['fader','페이더'], ['dial','다이얼'], ['joystick','조이스틱'],
    ['selector','단계 선택'], ['momentary-selector','복귀형 레버'],
    ['button','버튼'], ['switch','스위치'], ['indicator','표시등'],
    ['display','화면'], ['part','부품 표시'],
  ];
  const session = new Map();
  const number = value => Math.round(value * 100) / 100;
  const limit = (value,min,max) => Math.min(max,Math.max(min,value));
  const angle = value => number(((value % 360) + 360) % 360) % 360;
  const clone = value => structuredClone(value);
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const tint = value => /^#[0-9a-f]{6}$/i.test(value || '') ? value : null;
  const gainLevel = value => Number.isInteger(value) && value>=0 && value<=74;
  const formatGain = value => (value>0?'+':'') + value + ' dB';
  const emptyGainExample = {channels:[null,null],focus:null,pinned:false};
  const dialPosition = (record,value) => (value-record.angleRange[0])/(record.angleRange[1]-record.angleRange[0]);
  const boundedAngle = (record,value) => number(limit(value,...record.angleRange));
  const stopAngle = (record,index) => number(index*360/record.detents);
  const stopIndex = (record,value) => limit(Math.round(value*record.detents/360),0,record.detents-1);
  const closestPosition = (positions,value) => positions.reduce((best,point,index)=>
    Math.abs(point-value)<Math.abs(positions[best]-value)?index:best,0);

  function html(tag,text,attrs = {}) {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    return node;
  }

  function vector(tag,attrs = {}) {
    const node = document.createElementNS(ns,tag);
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    return node;
  }

  let annotationMeter;
  function annotationWidth(text,size) {
    if (!annotationMeter) annotationMeter=document.createElement('canvas').getContext('2d');
    if (!annotationMeter) return 0;
    annotationMeter.font=size+'px sans-serif';
    return annotationMeter.measureText(text).width;
  }

  function button(text,click) {
    const node = html('button',text,{type:'button'});
    node.addEventListener('click',click);
    return node;
  }

  function parse(source) {
    const root = new DOMParser().parseFromString(source,'image/svg+xml').documentElement;
    if (root.namespaceURI !== ns || root.localName !== 'svg') throw Error('장비 SVG를 열 수 없습니다.');
    const svg = document.importNode(root,true);
    svg.querySelectorAll('[data-artwork-ui],[data-device-ui],[data-selection],[data-editor-hit],script').forEach(node=>node.remove());
    return svg;
  }

  function find(svg,id) { return id ? svg.querySelector('#'+CSS.escape(id)) : null; }

  function region(element,relativeTo) {
    if (!element?.getBBox) return null;
    const box = element.getBBox();
    const matrix = relativeTo.getCTM().inverse().multiply(element.getCTM());
    const corners = [[0,0],[box.width,0],[0,box.height],[box.width,box.height]].map(([x,y])=>
      new DOMPoint(box.x+x,box.y+y).matrixTransform(matrix));
    const xs = corners.map(point=>point.x), ys = corners.map(point=>point.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    const width = Math.max(...xs)-x, height = Math.max(...ys)-y;
    return {x,y,width,height};
  }

  function panelRegions(svg,records,definitions,originalView) {
    if (!definitions?.length) return [];
    const [x,y,width,height]=originalView.trim().split(/[\s,]+/).map(Number);
    const entries=definitions.map(({label,anchors,include=[],edge,axis='x'})=>{
      const targets=anchors.map(id=>records.get(id)).filter(Boolean);
      if (targets.length!==anchors.length) return null;
      const elements=[...targets.map(record=>record.element),...include.map(id=>find(svg,id))];
      const boxes=elements.map(element=>region(element,svg)).filter(Boolean);
      if (boxes.length!==elements.length) return null;
      const horizontal=axis==='x';
      const size=horizontal ? 'width' : 'height';
      const pad=(horizontal ? height : width)*.2;
      const min=horizontal ? x : y;
      const max=min+(horizontal ? width : height);
      const start=edge==='start' ? min : Math.max(min,Math.min(...boxes.map(box=>box[axis]))-pad);
      const end=edge==='end' ? max : Math.min(max,Math.max(...boxes.map(box=>box[axis]+box[size]))+pad);
      const box=horizontal ? [start,y,end-start,height] : [x,start,width,end-start];
      return {label,targets,axis,start,end,view:box.map(number).join(' ')};
    });
    return entries.filter(Boolean);
  }

  function defaultColor(control,node) {
    return tint(node.getAttribute('data-emission-color')) || tint(control.color);
  }

  function attributeIds(node,name) {
    return (node.getAttribute(name)||'').split(/\s+/).filter(Boolean);
  }

  function holdDuration(node,name) {
    const attribute=node.getAttribute(name);
    const value=Number(attribute);
    return attribute?.trim() && Number.isFinite(value) && value>=0 ? value : null;
  }

  function lampsFor(svg,element,name) {
    return attributeIds(element,name).map(id=>find(svg,id)).filter(Boolean).map(node=>{
      const paint=node.getAttribute('data-emission-paint')==='stroke'?'stroke':'fill';
      return {node, initial:node.getAttribute('opacity'), visibility:node.getAttribute('visibility'),
        color:tint(node.getAttribute('data-emission-color')), paint, original:node.getAttribute(paint)};
    });
  }

  function isLit(lamp) {
    return (lamp.initial===null || Number(lamp.initial)>0) &&
      (lamp.color!==null || lamp.original!=='none') && lamp.visibility!=='hidden';
  }

  function paintLamps(lamps,on) {
    for (const {node,initial,visibility,color,paint,original} of lamps) {
      setAttr(node,'opacity',on===undefined?initial:on?'1':'0');
      if (on!==false) setAttr(node,'visibility',on?'visible':visibility);
      if (color) setAttr(node,paint,on===undefined?original:color);
    }
  }

  function rotaryParts(svg,target,kinematics,cx,cy,fillNodes) {
    const ids=kinematics.roll?.members || kinematics.rotateWith || [];
    if (!ids.length && !fillNodes.length && !kinematics.roll) return null;
    const members=[...new Set([...ids.map(id=>find(svg,id)),...fillNodes])]
      .filter(node=>node?.getCTM && node!==target);
    if (kinematics.roll) {
      const {axis,pitch}=kinematics.roll;
      if (!['x','y'].includes(axis) || !(Number.isFinite(pitch) && pitch>0)) return null;
      const records=members.map(node=>{
        const box=region(node,node.parentElement);
        const center=box[axis]+(axis==='x'?box.width:box.height)/2;
        return {node,center,transform:node.getAttribute('transform'),visibility:node.getAttribute('visibility')};
      });
      const first=Math.min(...records.map(member=>member.center));
      const span=Math.max(...records.map(member=>member.center))-first+pitch;
      return {axis,pitch,first,span,members:records};
    }
    const point=new DOMPoint(cx,cy).matrixTransform(target.getCTM());
    return {members:members.filter(node=>!target.contains(node)).map(node=>{
      const pivot=point.matrixTransform(node.getCTM().inverse());
      return {node,cx:pivot.x,cy:pivot.y,transform:node.getAttribute('transform')};
    })};
  }

  function panelKind(record) {
    if (record.selectorMomentary) return 'momentary-selector';
    if (record.rocker) return 'switch';
    if (record.kind === 'button' && /(?:^|[-\s])(?:switch|rocker|toggle)(?:[-\s]|$)|스위치|로커/i.test(record.id+' '+record.label)) return 'switch';
    return record.kind;
  }

  function panelLabel(record) {
    const localID=record.id.split('--').at(-1);
    const label=localID===record.id ? record.label : record.label.replace(/^.*? · /,'');
    const movement=localID.match(/^move-([12])-(up|stop|down)$/);
    if (movement) return 'MOVEMENT '+movement[1]+' · '+label;
    const channel=localID.match(/^ch([12])-(menu|act|up|down)$/);
    if (channel) return 'CH '+channel[1]+' · '+label;
    return label;
  }

  function putValue(state,id,value) {
    if (value===undefined) delete state.values[id];
    else Object.defineProperty(state.values,id,{value,enumerable:true,configurable:true,writable:true});
  }

  function rockerFaces(svg,element) {
    const off=find(svg,element.getAttribute('data-rocker-off'));
    const on=find(svg,element.getAttribute('data-rocker-on'));
    if (!off || !on) return null;
    const offOpacity=off.getAttribute('opacity');
    const onOpacity=on.getAttribute('opacity');
    const horizontal=element.getAttribute('data-switch-axis')==='horizontal';
    return {
      off,on,offOpacity,onOpacity,active:Number(onOpacity ?? '1')>0,
      cap:find(svg,element.getAttribute('data-rocker-cap')) || element,
      axis:horizontal?'x':'y', keys:horizontal?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown'],
      onAtStart:element.getAttribute('data-switch-on')==='start',
      clickToggles:element.getAttribute('data-switch-click')==='toggle',
      offLabel:element.getAttribute('data-switch-off-label') || 'OFF',
      onLabel:element.getAttribute('data-switch-on-label') || 'ON',
    };
  }

  function makeRecords(svg,controls) {
    const records = new Map();
    const fills = new Map();
    const linkedLights=new Set();
    for (const control of svg.querySelectorAll('[data-control-light],[data-light-alternate],[data-light-inactive]')) {
      for (const name of ['data-control-light','data-light-alternate','data-light-inactive']) {
        for (const id of attributeIds(control,name)) linkedLights.add(id);
      }
    }
    for (const fill of svg.querySelectorAll('[data-product-fill-for]')) {
      const id = fill.getAttribute('data-product-fill-for');
      const matches = fills.get(id) || [];
      matches.push(fill);
      fills.set(id,matches);
    }
    for (const group of svg.querySelectorAll('[data-product-fill-owner]')) {
      const owner = group.getAttribute('data-product-fill-owner');
      if (!find(svg,owner)?.contains(group)) {
        const matches = fills.get(owner) || [];
        matches.push(group);
        fills.set(owner,matches);
      }
    }
    for (const control of controls) {
      const element = find(svg,control.id);
      if (!element?.getBBox || records.has(control.id) ||
          element.closest('[data-artwork-passive="true"]')) continue;
      const rocker=rockerFaces(svg,element);
      const motionTarget=find(svg,element.getAttribute('data-control-motion-target'));
      let target = motionTarget || find(svg,control.targetId) || element;
      let kind = Object.hasOwn(kinds,control.kind) ? control.kind : 'part';
      if (rocker || element.hasAttribute('data-control-light') || element.hasAttribute('data-light-inactive') || element.hasAttribute('data-light-transition')) kind='button';
      if (kind==='button' && !motionTarget && !rocker) target = target.querySelector('[id$="-face"],[id$="-cap-body"]') || target;
      if (kind==='indicator') target = target.matches('circle,ellipse,path,rect,polygon') ? target
        : target.querySelector('circle,ellipse,path,rect,polygon') || target;
      if (linkedLights.has(element.id) || linkedLights.has(target.id) ||
          target.closest('[data-artwork-passive="true"]')) continue;
      const initialColor=defaultColor(control,target);
      if (kind==='indicator' && !initialColor) kind='part';
      const box = target.getBBox();
      const [cx,cy] = Array.isArray(control.center) && control.center.length === 2 && control.center.every(Number.isFinite)
        ? control.center : [box.x+box.width/2,box.y+box.height/2];
      const axis = control.axis==='x' ? 'x' : 'y';
      const transform = target.getAttribute('transform');
      const translation = transform?.match(/^\s*translate\(\s*([-+\d.e]+)[ ,]+([-+\d.e]+)\s*\)/i);
      const positionInParent = target.parentElement?.getCTM ? region(target,target.parentElement) : null;
      const fallback = axis==='x' ? positionInParent?.x+positionInParent?.width/2 : positionInParent?.y+positionInParent?.height/2;
      const original = Number(axis==='x' ? translation?.[1] : translation?.[2]);
      const start = Number.isFinite(original) ? original : fallback;
      const radius = control.radius ?? Math.min(Math.abs(control.min),Math.abs(control.max));
      if (kind==='fader' && !(Number.isFinite(start) && Number.isFinite(control.min) && Number.isFinite(control.max) && control.min < control.max)) kind = 'part';
      if (kind==='joystick' && !(Number.isFinite(radius) && radius>0)) kind = 'part';
      const lamps=lampsFor(svg,element,'data-control-light');
      const alternate=lampsFor(svg,element,'data-light-alternate');
      const inactiveLamps=lampsFor(svg,element,'data-light-inactive');
      const authoredLamps=kind==='button' && element.hasAttribute('data-default-color')
        ? new Map([...element.querySelectorAll('[data-led]')].map(node=>[node.dataset.led,node]))
        : null;
      const capLights=authoredLamps?.size ? {
        lamps:authoredLamps,
        initial:element.dataset.state || 'off',
        preferred:element.dataset.defaultColor,
      } : null;
      const moves=element.hasAttribute('data-control-dx') || element.hasAttribute('data-control-dy');
      const shift=['dx','dy'].map(axis=>Number(element.getAttribute('data-control-'+axis)));
      const partFills=new Set(fills.get(target.id));
      if (kind==='part' && target.getAttribute('data-part-include-descendant-fills')==='true') {
        for (const descendant of target.querySelectorAll('[id]')) {
          for (const node of fills.get(descendant.id) || []) partFills.add(node);
        }
      }
      records.set(control.id,{
        ...control,element,target,kind,axis,transform,translation,start,box,cx,cy,radius,
        selectorLayers:kind==='selector' ? [...new Set(control.selectorStates.flat())].map(id=>{
          const node=find(svg,id);
          return node ? {id,node,opacity:node.getAttribute('opacity'),fill:node.getAttribute('fill')} : null;
        }).filter(Boolean) : [],
        selectorZones:kind==='selector' ? control.selectorHits.map(id=>find(svg,id)) : [],
        selectorKeys:element.getAttribute('data-selector-axis')==='vertical'
          ? ['ArrowUp','ArrowDown'] : ['ArrowLeft','ArrowRight'],
        selectorLockHoldMs:holdDuration(element,'data-selector-lock-hold-ms'),
        selectorLockColor:tint(element.getAttribute('data-selector-lock-color')),
        lamps,alternate,inactiveLamps,rocker,capLights,lightGroup:element.getAttribute('data-light-group'),
        lightTransition:element.getAttribute('data-light-transition'),
        busSwap:attributeIds(element,'data-light-bus-swap'),
        busChannel:element.getAttribute('data-light-bus-channel'),
        clears:attributeIds(element,'data-button-clear'),
        selectTarget:element.getAttribute('data-select-target'),
        selectOnRelease:element.getAttribute('data-select-on-release')==='true',
        selectMap:new Map(attributeIds(element,'data-select-map').map(entry=>entry.split(':').map(Number))),
        holdCommandMs:holdDuration(element,'data-select-hold-ms'),
        holdSelectMap:new Map(attributeIds(element,'data-select-hold-map').map(entry=>entry.split(':').map(Number))),
        powerSource:element.getAttribute('data-power-source-control'),
        featureSource:element.getAttribute('data-feature-source-control'),
        displayAnnotation:element.getAttribute('data-display-annotation')==='true',
        displayAbove:find(svg,element.getAttribute('data-display-annotation-above')),
        displayExample:find(svg,element.getAttribute('data-display-example')),
        gainExamplePanel:kind==='gain-example' ? element.querySelector('[data-gain-example-panel]') : null,
        gainExampleLCD:element.getAttribute('data-gain-example-lcd'),
        gainExampleTarget:element.getAttribute('data-gain-example-target'),
        gainExampleCommand:element.getAttribute('data-gain-example-command'),
        autoTime:Number(element.getAttribute('data-light-transition-ms'))||0,
        locksGroup:element.getAttribute('data-locks-group'), lockedBy:element.getAttribute('data-locked-by'),
        switchLocksGroup:element.getAttribute('data-switch-locks-group'),
        holdOnMs:holdDuration(element,'data-button-hold-ms'),
        holdOffMs:holdDuration(element,'data-button-hold-off-ms'),
        releaseMaxMs:holdDuration(element,'data-button-release-max-ms'),
        momentary:element.getAttribute('data-button-action')==='momentary',
        initialButton:rocker ? rocker.active : capLights ? capLights.initial!=='off'
          : element.getAttribute('data-button-initial')==='on' || (alternate.some(isLit)?'program':lamps.some(isLit)),
        authoredValue:target.getAttribute('data-value'),
        authoredAngle:target.getAttribute('data-angle'),
        followButtonState:element.getAttribute('data-button-follow-state')!=='false',
        pressedShift:moves && shift.every(Number.isFinite)?shift:null,
        rotary:kind==='dial'?rotaryParts(svg,target,control,cx,cy,fills.get(target.id) || []):null,
        baseAngle:Number.isFinite(control.baseAngle)?control.baseAngle:0,
        label:control.label || control.id,
        fill:target.getAttribute('fill'), opacity:target.getAttribute('opacity'),visibility:target.getAttribute('visibility'),
        fillOpacity:target.getAttribute('fill-opacity'), text:target.textContent,
        initialColor, fills:[...partFills].map(node=>({
          node, visibility:node.getAttribute('visibility'),
        })),
      });
    }
    return records;
  }

  function validate(record,value) {
    switch (record.kind) {
      case 'fader': return Number.isFinite(value)
        ? record.positions ? record.positions[closestPosition(record.positions,value)] : number(limit(value,record.min,record.max))
        : undefined;
      case 'dial':
        if (!Number.isFinite(value)) return;
        if (record.angleRange) return boundedAngle(record,value);
        return record.detents ? stopAngle(record,stopIndex(record,value)) : angle(value);
      case 'joystick': {
        if (!Number.isFinite(value?.x) || !Number.isFinite(value?.y)) return;
        const scale=Math.min(1,record.radius/(Math.hypot(value.x,value.y)||1));
        return {x:number(value.x*scale),y:number(value.y*scale)};
      }
      case 'selector': return Number.isInteger(value) ? limit(value,0,record.selectorStates.length-1) : undefined;
      case 'gain-example': {
        if (!Array.isArray(value?.channels) || value.channels.length!==2 ||
            !value.channels.every(level=>level===null || gainLevel(level))) return;
        if (value.focus!==null && (![0,1].includes(value.focus) || value.channels[value.focus]===null)) return;
        return {channels:[...value.channels],focus:value.focus,pinned:value.focus!==null && value.pinned===true};
      }
      case 'button': return typeof value === 'boolean' || (record.alternate.length && ['program','transition'].includes(value))
        || record.capLights?.lamps.has(value) ? value : undefined;
      case 'part': return !record.selectionOnly && typeof value === 'boolean' ? value : undefined;
      case 'indicator': return typeof value?.on === 'boolean' ? {on:value.on,color:tint(value.color) || record.initialColor} : undefined;
      case 'display': return typeof value === 'string' ? value.replace(/[\r\n]+/g,' ').slice(0,120) : undefined;
    }
  }

  function cleanedState(records,input,includeHeld=false) {
    const result = {format,version:1,values:{}};
    if (input?.format !== format || input.version !== 1) return result;
    for (const [id,raw] of Object.entries(input.values || {})) {
      const record=records.get(id);
      if (!record || record.selectorMomentary && !includeHeld) continue;
      let saved=raw;


      if (record.angleRange && Number.isFinite(saved) && saved > record.angleRange[1] && saved < 360) {
        const wrapped = saved-360;
        if (Math.abs(wrapped-boundedAngle(record,wrapped)) < saved-record.angleRange[1]) saved=wrapped;
      }
      const value = validate(record,saved);
      if (value !== undefined) putValue(result,id,value);
    }
    for (const record of records.values()) {
      if (record.selectorLock && input.selectorLocks?.[record.selectorLock]===true) {
        (result.selectorLocks ||= {})[record.selectorLock]=true;
      }
    }
    const order=new Map(Object.keys(input.values || {}).map((id,i)=>[id,i]));
    const occupied=new Map();
    for (const record of records.values()) {
      if (!record.lightGroup) continue;
      const state=result.values[record.id] ?? record.initialButton;
      if (!state) continue;
      const key=record.lightGroup+'/'+state;
      const peer=occupied.get(key);
      if (!peer) occupied.set(key,record);
      else if ((order.get(record.id) ?? -1)>(order.get(peer.id) ?? -1)) {
        putValue(result,peer.id,false);
        occupied.set(key,record);
      } else putValue(result,record.id,false);
    }
    return result;
  }

  function setAttr(node,name,value) {
    if (value === null || value === undefined || value === '') node.removeAttribute(name);
    else node.setAttribute(name,value);
  }

  function paint(record,value,held=false) {
    const {target,transform,cx,cy,box,kind} = record;
    const base = transform ? transform+' ' : '';
    switch (kind) {
      case 'fader': {
        const offset = value===undefined ? 0 : number(value-record.start);
        const slanted = value!==undefined && record.axis==='y' && Number.isFinite(record.minX) && Number.isFinite(record.maxX);
        const slopeX = slanted ? number(record.minX+(record.maxX-record.minX)*(value-record.min)/(record.max-record.min)) : null;
        if (value===undefined) setAttr(target,'transform',transform);
        else if (record.translation) {
          const x = record.axis==='x' ? value : slopeX ?? Number(record.translation[1]);
          const y = record.axis==='y' ? value : Number(record.translation[2]);
          setAttr(target,'transform',`translate(${x} ${y})`+transform.slice(record.translation[0].length));
        } else {
          const move = record.axis==='x' ? `translate(${offset} 0) ` : `translate(0 ${offset}) `;
          setAttr(target,'transform',offset ? (move+base).trimEnd() : transform);
        }
        setAttr(target,'data-artwork-position',value);
        if (record.authoredValue!==null) {
          const percentage=(value-record.min)*100/(record.max-record.min);
          setAttr(target,'data-value',value===undefined ? record.authoredValue
            : number(record.axis==='y' ? 100-percentage : percentage));
        }
        if (record.positions) {
          setAttr(target,'data-artwork-setting',value===undefined?null:record.positionLabels[closestPosition(record.positions,value)]);
        }
        break;
      }
      case 'dial': {
        const rotary=record.rotary;
        const turned=value===undefined?0:value-record.baseAngle;
        if (rotary?.axis) {
          for (const {node,center,transform:original,visibility} of rotary.members) {
            const location=center-rotary.first;
            const offset=location+turned/360*rotary.pitch;
            const rolled=((offset%rotary.span)+rotary.span)%rotary.span;
            const distance=rolled-location;
            const [dx,dy]=rotary.axis==='x'?[distance,0]:[0,distance];
            setAttr(node,'transform',turned ? `translate(${number(dx)} ${number(dy)})${original?' '+original:''}` : original);
            setAttr(node,'visibility',turned && rolled>rotary.span-rotary.pitch+.01?'hidden':visibility);
          }
        } else {
          setAttr(target,'transform',turned ? `${base}rotate(${turned} ${number(cx)} ${number(cy)})` : transform);
          for (const member of rotary?.members || []) {
            const original=member.transform;
            setAttr(member.node,'transform',turned ? `${original?original+' ':''}rotate(${turned} ${number(member.cx)} ${number(member.cy)})` : original);
          }
        }
        setAttr(target,'data-artwork-angle',value);
        if (record.authoredAngle!==null) setAttr(target,'data-angle',value ?? record.authoredAngle);
        if (record.detents) {
          setAttr(target,'data-artwork-detent',value===undefined?null:stopIndex(record,value)+1);
          const indexMark=find(record.element.ownerSVGElement,record.indexMark);
          if (indexMark) indexMark.textContent=String(stopIndex(record,value ?? record.baseAngle)+1);
        }
        break;
      }
      case 'joystick':
        setAttr(target,'transform',value && (value.x || value.y) ? `translate(${value.x} ${value.y}) ${base}`.trimEnd() : transform);
        setAttr(target,'data-artwork-x',value?.x);
        setAttr(target,'data-artwork-y',value?.y);
        break;
      case 'selector': {
        const visible=new Set(record.selectorStates[value ?? record.selectorInitial]);
        for (const layer of record.selectorLayers) {
          const opacity=value===undefined ? layer.opacity : visible.has(layer.id) ? '1' : '0';
          setAttr(layer.node,'opacity',opacity);
        }
        setAttr(target,'data-artwork-setting',value===undefined ? null : record.selectorLabels[value]);
        break;
      }
      case 'gain-example': {
        const panel=record.gainExamplePanel;
        if (!panel) break;
        const focused=value?.focus===0 || value?.focus===1;
        setAttr(panel,'display',focused ? null : 'none');
        panel.querySelector('[data-gain-example-value]').textContent=focused
          ? 'MIC '+(value.focus+1)+'  '+formatGain(value.channels[value.focus]) : '';
        panel.querySelector('[data-gain-example-focus]').textContent=focused
          ? value.pinned ? 'FOCUS PINNED' : 'CHANNEL FOCUS' : '';
        break;
      }
      case 'button': {
        if (record.rocker) {
          const {off,on,offOpacity,onOpacity}=record.rocker;
          setAttr(off,'opacity',value===undefined?offOpacity:value?'0':'1');
          setAttr(on,'opacity',value===undefined?onOpacity:value?'1':'0');
          paintLamps(record.lamps,value);
          paintLamps(record.inactiveLamps,value===undefined?undefined:value===false);
          break;
        }
        const travel = number(limit(box.height*.11,.5,2));
        const lightDriven=record.lamps.length||record.alternate.length||record.inactiveLamps.length||record.capLights;
        if (record.capLights) {
          const {initial,preferred,lamps}=record.capLights;
          const color=value===undefined ? initial : value===true ? preferred : value || 'off';
          record.element.dataset.state=color;
          for (const [name,layer] of lamps) layer.setAttribute('opacity',name===color?'1':'0');
        }
        const direction=value===undefined?0:Number(Boolean(value))-Number(Boolean(record.initialButton));
        const shift=record.pressedShift?.map(delta=>delta*direction);
        const steered=shift?.some(delta=>delta!==0);
        const recessed=(held || (record.momentary && value)) && !record.pressedShift;
        const latched=record.followButtonState && value && !lightDriven && !record.pressedShift;
        const rest=steered ? `translate(${shift.join(' ')})${transform?' '+transform:''}`
          : latched ? `${base}translate(0 ${travel})` : transform;
        const depth=`translate(${number(cx)} ${number(cy+travel*.55)}) scale(.95) translate(${number(-cx)} ${number(-cy)})`;
        setAttr(target,'transform',recessed?`${base}${depth}`:rest);
        setAttr(target,'data-artwork-pressed',recessed || record.followButtonState && value && (!lightDriven || steered) ? 'true' : null);
        paintLamps(record.lamps,record.momentary && held ? true : value===undefined ? undefined : value===true);
        paintLamps(record.alternate,value===undefined?undefined:['program','transition'].includes(value));
        paintLamps(record.inactiveLamps,value===undefined?undefined:value===false);
        break;
      }
      case 'indicator':
        setAttr(target,'fill',value?.on ? value.color : value && record.initialOn ? (tint(record.offFill) || record.fill) : record.fill);
        setAttr(target,'opacity',value?.on ? '1' : value ? '0' : record.opacity);
        setAttr(target,'fill-opacity',value?.on ? '1' : record.fillOpacity);
        setAttr(target,'data-artwork-lit',value?.on ? 'true' : null);
        break;
      case 'display':
        if (target.localName==='text') {
          target.textContent = value ?? record.text;
        } else {
          record.caption?.remove();
          if (!value || box.height <= 0 || box.width <= 0) break;
          const size = number(Math.min(box.height*.52,box.width*.84/Math.max(2,value.length)*1.55));
          const label = vector('text',{x:number(cx),y:number(cy),'text-anchor':'middle','dominant-baseline':'central',
            'font-family':'sans-serif','font-size':size,fill:'#161616',stroke:'none','data-artwork-display':record.id});
          if (record.displayAbove) {
            record.displayAbove.after(label);
            label.setAttribute('fill','#f5f5f5');
            label.setAttribute('stroke','#161616');
            label.setAttribute('stroke-width','2.5');
            label.setAttribute('paint-order','stroke');
          } else if (target.localName==='g') target.append(label);
          else {
            setAttr(label,'transform',transform);
            target.after(label);
          }
          label.textContent = value;
          if (record.displayAnnotation) {
            const available=box.width*.84;
            const measured=annotationWidth(value,size);
            const fitted=measured>available ? number(size*available/measured) : size;
            label.setAttribute('font-size',fitted);
            if (record.displayAbove) label.setAttribute('stroke-width',number(Math.min(2.5,fitted*.18)));
          }
          record.caption = label;
        }
        break;
      case 'part':
        setAttr(target,'visibility',value===false ? 'hidden' : record.visibility);
        for (const fill of record.fills) setAttr(fill.node,'visibility',value===false ? 'hidden' : fill.visibility);
        break;
    }
  }

  function paintSelectorChannel(records,values,channel) {
    const peers=[...records.values()].filter(record=>record.selectorChannel===channel);
    const active=Object.keys(values).findLast(id=>records.get(id)?.selectorChannel===channel);
    if (active===undefined) {
      for (const peer of peers) {
        for (const layer of peer.selectorLayers) setAttr(layer.node,'opacity',layer.opacity);
      }
      return;
    }
    for (const peer of peers) {
      if (peer.id===active) paint(peer,values[active]);
      else for (const layer of peer.selectorLayers) setAttr(layer.node,'opacity','0');
    }
  }

  function partElements(record,svg) {
    const examplePanel=record.displayExample?.querySelector('[data-gain-example-panel]');
    const displayContents=[record.displayAbove,record.caption,examplePanel].filter(node=>node && !node.closest('[display="none"]'));
    const parts=[record.element,record.target,...displayContents,...record.fills.map(fill=>fill.node),
      ...(record.rotary?.members.map(member=>member.node) || [])];
    if (record.rocker) parts.push(record.rocker.cap,record.rocker.off,record.rocker.on);
    if (record.indexMark) parts.push(find(svg,record.indexMark));
    parts.push(...record.selectorLayers.map(layer=>layer.node));
    const bounds=region(record.element,svg);
    if (bounds) {
      for (const {node} of [...record.lamps,...record.alternate]) {
        const box=region(node,svg);
        if (box && box.x<=bounds.x+bounds.width && box.y<=bounds.y+bounds.height &&
            box.x+box.width>=bounds.x && box.y+box.height>=bounds.y) parts.push(node);
      }
    }
    return [...new Set(parts.filter(node=>node?.isConnected))];
  }

  function crop(svg,record) {
    const boxes=partElements(record,svg).map(element=>region(element,svg)).filter(box=>box && Math.max(box.width,box.height)>0);
    if (!boxes.length) throw Error('부품의 표시 범위를 찾을 수 없습니다.');
    const x=Math.min(...boxes.map(box=>box.x)), y=Math.min(...boxes.map(box=>box.y));
    const width=Math.max(...boxes.map(box=>box.x+box.width))-x;
    const height=Math.max(...boxes.map(box=>box.y+box.height))-y;
    const pad=Math.max(2,Math.min(width,height)*.14);
    return [x-pad,y-pad,width+pad*2,height+pad*2].map(number);
  }

  function isolate(svg,record) {
    const keep=new Set([svg]);
    const queue=[];
    const referenced=new Set();
    function add(element) {
      if (keep.has(element)) return;
      keep.add(element);
      queue.push(element);
    }
    function retain(element) {
      add(element);
      for (const child of element.querySelectorAll('*')) add(child);
      for (let parent=element.parentElement; parent && parent!==svg; parent=parent.parentElement) add(parent);
    }
    for (const item of partElements(record,svg)) retain(item);
    for (const fill of svg.querySelectorAll('[data-product-fill-for]')) {
      if (keep.has(find(svg,fill.getAttribute('data-product-fill-for')))) retain(fill);
    }
    for (const meta of svg.querySelectorAll(':scope > style,:scope > title,:scope > desc,:scope > metadata')) retain(meta);
    queue.push(svg);
    for (const item of queue) {
      const ids=[];
      for (const attribute of item.attributes) {
        if (attribute.localName==='href' && attribute.value.startsWith('#')) ids.push(attribute.value.slice(1));
        for (const match of attribute.value.matchAll(/url\(\s*['"]?#([^)\s'"]+)['"]?\s*\)/g)) ids.push(match[1]);
      }
      if (item.localName==='style') for (const match of item.textContent.matchAll(/url\(\s*['"]?#([^)\s'"]+)['"]?\s*\)/g)) ids.push(match[1]);
      for (const id of ids) {
        if (referenced.has(id)) continue;
        referenced.add(id);
        const target=find(svg,id);
        if (!target) continue;
        if (!keep.has(target) && !target.closest('defs')) {
          let definitions=svg.querySelector(':scope > defs');
          if (!definitions) {
            definitions=vector('defs');
            svg.prepend(definitions);
          }
          definitions.append(target);
        }
        retain(target);
      }
    }
    function discard(parent) {
      for (const child of [...parent.children]) {
        if (keep.has(child)) discard(child);
        else child.remove();
      }
    }
    discard(svg);
  }

  function paintSelectorLock(record,position,signal) {
    if (!record.selectorLockColor) return;
    const active=record.selectorStates[position ?? record.selectorInitial];
    for (const {id,node,fill} of record.selectorLayers) {
      setAttr(node,'fill',signal && active.includes(id) ? record.selectorLockColor : fill);
    }
  }

  function powerLayers(svg) {
    const groups=new Map();
    for (const node of svg.querySelectorAll('[data-power-layer-control]')) {
      const control=node.getAttribute('data-power-layer-control');
      const layers=groups.get(control) || [];
      layers.push({node,display:node.getAttribute('display')});
      groups.set(control,layers);
    }
    return groups;
  }

  function isPowered(record,values) {
    return values[record.id] ?? record.initialButton;
  }

  function paintPowerLayers(layers,record,values) {
    if (!layers || !record) return;

    const powered=isPowered(record,values);
    for (const {node,display} of layers) setAttr(node,'display',powered ? display : 'none');
  }

  function paintPoweredCaption(record,records,values) {
    if (!record?.caption) return;
    const power=records.get(record.powerSource);
    if (power) setAttr(record.caption,'display',isPowered(power,values) ? null : 'none');
    if (record.displayExample) {
      const focus=values[record.displayExample.id]?.focus;
      setAttr(record.caption,'aria-hidden',focus===0 || focus===1 ? 'true' : null);
    }
  }

  function exportSVG({source,controls = [],initialState,part}) {
    const svg = parse(source);
    const edited=new Set(Object.keys(initialState?.values||{}));
    const groups=new Set([...edited].map(id=>find(svg,id)?.getAttribute('data-light-group')).filter(Boolean));
    const channels=new Set(controls.filter(control=>edited.has(control.id) && control.selectorChannel)
      .map(control=>control.selectorChannel));
    const lockSignal=initialState?.selectorLockSignal;
    const layers=powerLayers(svg);
    const wanted=controls.filter(control=>control.id===part || edited.has(control.id) || layers.has(control.id) ||
      (lockSignal && control.selectorLock===lockSignal) ||
      channels.has(control.selectorChannel) ||
      (groups.size && groups.has(find(svg,control.id)?.getAttribute('data-light-group'))));
    if (!wanted.length && !part) return new XMLSerializer().serializeToString(svg);
    const measuring = html('div',null,{style:'position:fixed;left:-10000px;top:0;width:1000px;visibility:hidden;pointer-events:none','aria-hidden':'true'});
    measuring.append(svg);
    document.body.append(measuring);
    try {
      const records = makeRecords(svg,wanted);
      const state = cleanedState(records,initialState,true);
      for (const [id,record] of records) {
        if (Object.hasOwn(state.values,id)) paint(record,state.values[id]);
        paintPoweredCaption(record,records,state.values);
        if (lockSignal && record.selectorLock===lockSignal) paintSelectorLock(record,state.values[id],true);
      }
      for (const channel of channels) paintSelectorChannel(records,state.values,channel);
      for (const [id,group] of layers) paintPowerLayers(group,records.get(id),state.values);
      if (part) {
        const record = records.get(part);
        if (!record) throw Error('현재 도면에 선택한 부품이 없습니다.');
        const area = crop(svg,record);
        isolate(svg,record);
        svg.setAttribute('viewBox',area.join(' '));
        svg.setAttribute('width',area[2]);
        svg.setAttribute('height',area[3]);
        svg.setAttribute('overflow','hidden');
      }
      return new XMLSerializer().serializeToString(svg);
    } finally { measuring.remove(); }
  }

  function download(source,name) {
    const url = URL.createObjectURL(new Blob([source],{type:'image/svg+xml;charset=utf-8'}));
    const link = html('a',null,{href:url,download:name});
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
  }

  function mount(host,options) {
    const {source,controls=[],initialState,title='장비 도면',instanceId,compact,stageHost,fixedView} = options;
    const svg = parse(source);
    const originalView = svg.getAttribute('viewBox') || `0 0 ${svg.width.baseVal.value} ${svg.height.baseVal.value}`;
    svg.setAttribute('viewBox',originalView);
    const app = html('div',null,{class:'artwork-editor'+(compact?' artwork-compact':'')});
    app.addEventListener('pointerdown',()=>app.setAttribute('data-pointer-input',''),{capture:true});
    app.addEventListener('keydown',()=>app.removeAttribute('data-pointer-input'),{capture:true});
    app.addEventListener('focusout',event=>{
      if (!app.contains(event.relatedTarget)) app.removeAttribute('data-pointer-input');
    });
    const drawingAspect=view=>{
      const [,,width,height]=view.trim().split(/[\s,]+/).map(Number);
      return width>0 && height>0 ? width/height : 1;
    };
    app.toggleAttribute('data-wide',drawingAspect(originalView)>=3.2);
    app.style.setProperty('--artwork-aspect',drawingAspect(originalView));
    const stage = html('div',null,{class:'artwork-stage','aria-label':title+' 조작 그림'});
    const inspector = html('section',null,{class:'artwork-inspector','aria-label':'조작부',tabindex:'-1'});
    const toolbar = html('div',null,{class:'artwork-toolbar'});
    const panes = html('div',null,{class:'artwork-pane-mode',role:'group','aria-label':'작업 화면'});
    const showDrawing = button('도면',()=>showPane('drawing'));
    const showControls = button('조작부',()=>showPane('controls'));
    function showPane(mode) {
      if (app.dataset.pane===mode) return;
      const toolbarPinned=app.getBoundingClientRect().top<toolbar.getBoundingClientRect().top-1;
      app.dataset.pane=mode;
      showDrawing.setAttribute('aria-pressed',String(mode==='drawing'));
      showControls.setAttribute('aria-pressed',String(mode==='controls'));
      if (toolbarPinned) app.scrollIntoView({block:'start'});
    }
    panes.append(showDrawing,showControls);
    const editingTools = html('div',null,{class:'artwork-toolbar-group',role:'group','aria-label':'도면 편집'});
    const savingTools = html('div',null,{class:'artwork-toolbar-group artwork-toolbar-save',role:'group','aria-label':'파일 저장'});
    const saveOptions = html('details',null,{class:'artwork-save-options'});
    const saveOptionsButton = html('summary','저장 옵션');
    const saveOptionsMenu = html('div',null,{class:'artwork-save-options-menu'});
    const savePartLabel = html('p','',{class:'artwork-save-part-label'});
    saveOptions.append(saveOptionsButton,saveOptionsMenu);
    function closeSaveOptions(restoreFocus) {
      if (!saveOptions.open) return;
      saveOptions.open=false;
      if (restoreFocus) saveOptionsButton.focus({preventScroll:true});
    }
    saveOptions.addEventListener('keydown',event=>{
      if (event.key!=='Escape' || !saveOptions.open) return;
      event.preventDefault();
      closeSaveOptions(true);
    });
    saveOptions.addEventListener('focusout',event=>{
      if (event.relatedTarget && !saveOptions.contains(event.relatedTarget)) closeSaveOptions(false);
    });
    const zoom = button('부품 확대',()=>{
      setZoom(!zoomed);
      if (zoomed && app.dataset.pane==='controls') showPane('drawing');
    });
    const undo = button('실행 취소',()=>transfer('back','forward'));
    const redo = button('다시 실행',()=>transfer('forward','back'));
    const reset = button('초기 상태',()=>{
      if (capture || rangeEdits.size) return;
      const before=clone(state);
      restore({format,version:1,values:{}});
      commit(before);
    });
    const save = button('현재 SVG 저장',()=>saveDrawing());
    save.classList.add('artwork-save-svg');
    const savePart = button('부품 SVG 저장',()=>{
      saveDrawing(selected);
      closeSaveOptions(true);
    });
    const heldOptions = html('div',null,{class:'artwork-held-options',hidden:''});
    const heldButtons = [0,2].map(position=>button('',()=>{
      const record=records.get(selected);
      if (!record?.selectorMomentary || isLocked(record)) return;
      const snapshot=clone(state);
      putValue(snapshot,record.id,position);
      saveDrawing(undefined,snapshot,'__'+fileName(record.label+' '+record.selectorLabels[position]));
      closeSaveOptions(true);
    }));
    heldOptions.append(...heldButtons);
    savingTools.append(save,saveOptions);
    editingTools.append(zoom,undo,redo,reset);
    if (options.onExportPNG) {
      const savePNG = button('투명 PNG 저장',async ()=>{
        savePNG.disabled=true;
        try {
          await options.onExportPNG(exportSVG({source,controls,initialState:stateForExport()}),saveStem+'.png');
          status.textContent='투명 PNG를 저장했습니다.';
        } catch (error) {
          status.textContent=error.message;
        } finally {
          savePNG.disabled=false;
          closeSaveOptions(true);
        }
      });
      savePNG.classList.add('artwork-save-png');
      saveOptionsMenu.append(savePNG);
    }
    saveOptionsMenu.append(savePart,savePartLabel,heldOptions);
    const controlSelect = html('select',null,{'aria-label':'조작부 선택'});
    const controlsLabel = html('label','도면의 부품');
    controlsLabel.append(controlSelect);
    const filter = html('input',null,{class:'artwork-search',type:'search',placeholder:'조작부 검색','aria-label':'조작부 검색'});
    const index = html('div',null,{class:'artwork-index'});
    const groups = html('div',null,{class:'artwork-groups'});
    const empty = html('p','일치하는 조작부가 없습니다.',{class:'artwork-empty',hidden:''});
    const status = html('output',null,{class:'artwork-status',role:'status','aria-live':'polite'});
    if (controls.length>20) index.append(filter);
    const partPicker=html('details',null,{class:'artwork-part-picker'});
    partPicker.append(html('summary','부품 선택'),controlsLabel);
    if (!fixedView) index.append(partPicker);
    if (fixedView) {
      inspector.append(index,groups,empty,status);
      toolbar.append(undo,redo,reset,save);
    } else {
      inspector.append(html('h2','조작부',{class:'artwork-inspector-title'}),index,groups,empty);
      toolbar.append(panes,savingTools,editingTools,status);
    }
    stage.append(svg);
    const scene = html('div',null,{class:'artwork-scene'});
    const visual=html('div',null,{class:'artwork-visual'});
    const regionNav=html('div',null,{class:'artwork-region-nav',role:'group','aria-label':'도면 확대 구역',hidden:''});


    const measuring = stageHost && html('div',null,{
      style:'position:fixed;left:-10000px;top:0;width:1000px;visibility:hidden;pointer-events:none',
      'aria-hidden':'true',
    });
    if (measuring) {
      measuring.append(stage);
      document.body.append(measuring);
      app.append(toolbar,inspector);
    } else {
      visual.append(regionNav,stage);
      if (options.evidence) visual.append(options.evidence);
      scene.append(visual,inspector);
      app.append(toolbar,scene);
    }
    host.replaceChildren(app);
    app.dataset.pane='drawing';
    showDrawing.setAttribute('aria-pressed','true');
    showControls.setAttribute('aria-pressed','false');

    const records = makeRecords(svg,controls);
    const layers=powerLayers(svg);
    const lightGroups=new Map();
    const locks=new Map();
    for (const record of records.values()) {
      if (record.locksGroup) locks.set(record.locksGroup,record);
      if (record.rocker && record.switchLocksGroup) locks.set(record.switchLocksGroup,record);
      if (!record.lightGroup) continue;
      const peers=lightGroups.get(record.lightGroup) || [];
      peers.push(record);
      lightGroups.set(record.lightGroup,peers);
    }
    const lockDependents=new Map();
    for (const record of records.values()) {
      const sources=new Set([locks.get(record.lockedBy),records.get(record.powerSource),
        records.get(record.featureSource)].filter(Boolean));
      for (const source of sources) {
        const dependents=lockDependents.get(source) || [];
        dependents.push(record);
        lockDependents.set(source,dependents);
      }
    }
    let state = cleanedState(records,initialState);
    const saved = instanceId ? session.get(instanceId) : null;
    const history = saved && equal(saved.state,state) ? clone(saved.history) : {back:[],forward:[]};
    const choices=[...records.values()];
    const firstControl=controlGroups.filter(([kind])=>kind!=='gain-example')
      .map(([kind])=>choices.find(record=>panelKind(record)===kind)).find(Boolean);
    let selected = firstControl?.id || '', zoomed = false, capture, press, transition;
    const regions=panelRegions(svg,records,options.regions,originalView);
    const regionButtons=new Map();
    let activeRegion=null;
    let labelRegion=null, clippedLabels=[];
    const eventLifetime = new AbortController();
    document.addEventListener('pointerdown',event=>{
      if (!saveOptions.contains(event.target)) closeSaveOptions(false);
    },{signal:eventLifetime.signal});
    const rangeEdits = new Map();
    const categories = new Map();
    const overlay = vector('g',{'data-artwork-ui':'',stroke:'none'});
    svg.append(overlay);

    function valueOf(record) {
      return Object.hasOwn(state.values,record.id) ? state.values[record.id] : undefined;
    }

    function shown(record) {
      if (record.selectorMomentary) return press?.record===record ? press.position : record.selectorInitial;
      const value = valueOf(record);
      if (record.kind==='button') return Boolean(value ?? record.initialButton);
      return value ?? ({selector:record.selectorInitial,fader:record.start,dial:record.baseAngle,joystick:{x:0,y:0},
        indicator:{on:Boolean(record.initialOn),color:record.initialColor},display:'',part:record.visibility!=='hidden'})[record.kind];
    }
    function buttonState(record) { return valueOf(record) ?? record.initialButton; }

    function stateForExport() {
      if (press?.selectorLockSignal) return {...state,selectorLockSignal:press.record.selectorLock};
      if (!press || !(press.record.momentary || press.record.selectorMomentary)) return state;
      const snapshot=clone(state);
      putValue(snapshot,press.record.id,press.record.selectorMomentary ? press.position : true);
      return snapshot;
    }

    function selectorLocked(record) {
      return record.selectorLock && state.selectorLocks?.[record.selectorLock]===true;
    }

    function beginSelectorPress(record,gesture) {
      if (press || capture || transition || ![-1,1].includes(gesture.direction)) return false;
      const locked=selectorLocked(record);
      press={record,...gesture,selectorLockSignal:locked};
      if (!locked) press.onRelease=()=>stepSelector(record,gesture.direction);
      if (record.selectorLockHoldMs!==null) {
        press.timer=setTimeout(()=>{
          const before=finishedState();
          if (locked) {
            delete state.selectorLocks[record.selectorLock];
            if (!Object.keys(state.selectorLocks).length) delete state.selectorLocks;
          } else (state.selectorLocks ||= {})[record.selectorLock]=true;
          press.onRelease=null;
          press.selectorLockSignal=false;
          repaint(record);
          status.textContent=locked?'조작 잠금 해제':'조작 잠금';
          commit(before);
        },record.selectorLockHoldMs);
      }
      if (locked) status.textContent='조작 잠금 상태';
      repaint(record);
      return true;
    }

    function lockReason(record) {
      const lock=locks.get(record.lockedBy);
      const power=records.get(record.powerSource);
      if (power && !shown(power)) {
        return layers.has(power.id) ? '장비의 POWER를 켜면 조작할 수 있습니다.' : '제품 도면의 전원이 꺼져 있습니다.';
      }
      const feature=records.get(record.featureSource);
      if (feature && !shown(feature)) {
        const name=feature.element.getAttribute('aria-label') || panelLabel(feature);
        return `${name}을 켜면 선택할 수 있습니다.`;
      }
      if (lock && shown(lock)) return '전면 잠금 상태';
      return '';
    }

    function isLocked(record) { return Boolean(lockReason(record)); }

    function refreshInputLock(record) {
      if (!record.inputGuard) return;
      const reason=lockReason(record);
      record.inputGuard.disabled=Boolean(reason);
      record.row.title=reason;
      if (record.lockNote) {
        record.lockNote.hidden=!reason;
        record.lockNote.textContent=reason;
      }
      if (record.hit) {
        setAttr(record.hit,'aria-disabled',reason ? 'true' : null);
        setAttr(record.hit,'aria-description',reason);
      }
    }

    function pressDuration(record,active) {
      if (record.locksGroup) return active ? 1000 : 2000;
      return active ? record.holdOffMs ?? record.holdOnMs : record.holdOnMs;
    }

    function releasePress(committed=false) {
      if (!press) return;
      const {record,timer,onRelease}=press;
      clearTimeout(timer);
      press=null;
      if (committed && onRelease) onRelease();
      else if (record.momentary && record.initialButton && valueOf(record)===undefined) applyValue(record,false);
      else repaint(record);
    }

    function beginPress(record,gesture) {
      if (record.selectorLock) return beginSelectorPress(record,gesture);
      if (press || capture || isLocked(record)) return false;
      if (record.selectorMomentary) {
        if (![0,2].includes(gesture.position)) return false;
      } else if (record.kind!=='button' || record.rocker || record.pressedShift) return false;
      press={record,...gesture};
      if (record.holdCommandMs!==null) {
        press.onRelease=()=>runButtonCommand(record);
        press.timer=setTimeout(()=>{
          press.onRelease=null;
          runButtonCommand(record,record.holdSelectMap);
        },record.holdCommandMs);
        repaint(record);
        return true;
      }
      if (record.selectOnRelease && record.selectTarget) {
        press.onRelease=()=>{
          repaint(record);
          runButtonCommand(record);
        };
      }
      if (record.gainExampleTarget) {
        const teaching=records.get(record.gainExampleTarget);
        const value=teaching && valueOf(teaching);
        if (value && value.focus!==null) press.onRelease=()=>{
          repaint(record);
          changeGainFocus(teaching,record.gainExampleCommand);
        };
      }
      const active=shown(record);
      const duration=pressDuration(record,active);
      if (duration!==null) {
        const toggle=()=>{
          applyValue(record,!active);
          status.textContent=record.locksGroup
            ? active?'전면 잠금 해제':'전면 잠금'
            : record.label+(active?' · 꺼짐':' · 켜짐');
        };
        if (duration===0) {
          const deadline=performance.now()+(record.releaseMaxMs ?? Infinity);
          press.onRelease=()=>{
            if (performance.now()<deadline) toggle();
            else repaint(record);
          };
        }
        else press.timer=setTimeout(toggle,duration);
      }
      repaint(record);
      return true;
    }

    function finishedState() {
      const finished=clone(state);
      if (capture) putValue(finished,capture.record.id,capture.before);
      for (const [id,edit] of rangeEdits) putValue(finished,id,edit.before);
      return finished;
    }

    function recordState(finished = finishedState()) {
      if (instanceId) session.set(instanceId,{state:clone(finished),history:clone(history)});
      options.onStateChange?.(clone(finished));
    }

    function updateButtons() {
      const editing=Boolean(capture || rangeEdits.size || transition);
      undo.disabled=editing || !history.back.length;
      redo.disabled=editing || !history.forward.length;
      reset.disabled=editing || !(Object.keys(state.values).length || Object.keys(state.selectorLocks || {}).length);
      const record=records.get(selected);
      zoom.disabled=!record;
      zoom.title=record ? panelLabel(record) : '';
      savePart.disabled=!record || (record.kind==='part' && shown(record)===false)
        || (record.selectionOnly && record.element.closest('[visibility="hidden"],[display="none"]'));
      savePartLabel.textContent=record ? panelLabel(record) : '';
      savePartLabel.hidden=!record;
      heldOptions.hidden=!record?.selectorMomentary || isLocked(record);
      if (!heldOptions.hidden) {
        heldButtons.forEach((control,index)=>{
          const label=record.selectorLabels[index*2];
          control.textContent=label+(label.endsWith(' 누름')?'':' 누름')+' SVG';
        });
      }
    }

    function commit(before) {
      const after=finishedState();
      if (!equal(before,after)) {
        history.back.push(before);
        if (history.back.length>60) history.back.shift();
        history.forward=[];
        recordState(after);
      }
      updateButtons();
    }

    function change(record,value) {
      const safe = validate(record,value);
      if (safe===undefined) return;

      if (record.selectorChannel) putValue(state,record.id,undefined);
      putValue(state,record.id,safe);
      repaint(record);
      updateButtons();
    }

    function repaint(record) {
      const held=press?.record===record;
      paint(record,record.selectorMomentary ? (held ? press.position : undefined) : valueOf(record),held);
      if (record.selectorChannel) paintSelectorChannel(records,state.values,record.selectorChannel);
      if (record.selectorLock) paintSelectorLock(record,shown(record),held && press.selectorLockSignal);
      paintPowerLayers(layers.get(record.id),record,state.values);
      paintPoweredCaption(record,records,state.values);
      if (record.gainExampleLCD) paintPoweredCaption(records.get(record.gainExampleLCD),records,state.values);
      moveHit(record);
      record.refreshRow?.();
      for (const dependent of lockDependents.get(record) || []) {
        paintPoweredCaption(dependent,records,state.values);
        refreshInputLock(dependent);
      }
    }

    function restore(next) {
      const affected = new Set([...Object.keys(state.values),...Object.keys(next.values)]);
      state=next;
      for (const record of records.values()) {
        if (affected.has(record.id) || record.selectorLock) repaint(record);
      }
      updateButtons();
    }

    function transfer(from,to) {
      if (capture || rangeEdits.size || transition || !history[from].length) return;
      history[to].push(clone(state));
      restore(history[from].pop());
      recordState();
    }

    function applyValue(record,value) {
      if (transition || isLocked(record) || selectorLocked(record) || capture?.record===record || rangeEdits.has(record.id)) return;
      if ((record.rocker || record.kind==='selector') && value===shown(record)) return;
      const before=finishedState();
      if (value===true && record.lightGroup) {
        if (buttonState(record)==='program') return;
        for (const peer of lightGroups.get(record.lightGroup)) {
          if (peer!==record && buttonState(peer)===true) change(peer,false);
        }
      }
      change(record,value);
      completeBusTravel(record,before.values[record.id]);
      commit(before);
    }

    function changeGainFocus(record,command) {
      const value=valueOf(record);
      if (!value || value.focus===null || command==='pin' && value.pinned) return;
      if (command==='pin') applyValue(record,{...value,pinned:true});
      if (command==='dismiss') applyValue(record,{...value,focus:null,pinned:false});
    }

    function runButtonCommand(record,map=record.selectMap) {
      if (transition || capture || rangeEdits.size || isLocked(record)) return;
      const before=finishedState();
      for (const id of record.clears) {
        const target=records.get(id);
        if (target?.kind==='button' && shown(target)) change(target,false);
      }
      const target=records.get(record.selectTarget);
      if (target?.kind==='selector' && !isLocked(target) && !selectorLocked(target)) {
        const position=shown(target);
        const next=map.get(position);
        if (next!==undefined && next!==position) change(target,next);
      }
      commit(before);
    }

    function swapBuses(record) {
      const [programGroup,previewGroup]=record.busSwap.map(group=>lightGroups.get(group) || []);
      const preview=previewGroup.find(peer=>buttonState(peer)===true);
      if (!preview) return;
      const program=programGroup.find(peer=>buttonState(peer)===true);
      for (const peer of programGroup) change(peer,peer.busChannel===preview.busChannel);
      if (program) {
        for (const peer of previewGroup) change(peer,peer.busChannel===program.busChannel);
      }
    }

    function startBusSwap(record) {
      if (transition || capture || rangeEdits.size || isLocked(record)) return;
      const before=finishedState();
      const complete=()=>{
        transition=null;
        swapBuses(record);
        commit(before);
      };
      if (record.autoTime>0) {
        transition=setTimeout(complete,record.autoTime);
        updateButtons();
      } else complete();
    }

    function completeBusTravel(record,original) {
      if (record.kind!=='fader' || record.busSwap.length!==2) return;
      const start=original ?? record.start;
      const end=shown(record);
      if (start!==end && [record.min,record.max].includes(start) && [record.min,record.max].includes(end)) swapBuses(record);
    }

    function changeProgram(record) {
      if (transition || capture || rangeEdits.size || isLocked(record)) return;
      const peers=lightGroups.get(record.lightTransition) || [];
      const preview=peers.find(peer=>buttonState(peer)===true);
      if (!preview) return;
      const program=peers.find(peer=>buttonState(peer)==='program');
      const before=finishedState();
      const complete=()=>{
        transition=null;
        if (program) change(program,true);
        change(preview,'program');
        commit(before);
      };
      if (record.autoTime>0 && program) {
        transition=setTimeout(complete,record.autoTime);
        change(preview,'transition');
      } else complete();
    }

    function completeEdit(record,original,committed) {
      if (committed) {
        const before=finishedState();
        putValue(before,record.id,original);
        completeBusTravel(record,original);
        commit(before);
      } else {
        putValue(state,record.id,original);
        repaint(record);
        updateButtons();
      }
    }

    function fraction(record,value) {
      return record.axis==='x' ? (value-record.min)/(record.max-record.min) : (record.max-value)/(record.max-record.min);
    }

    function bindRange(record,input,toValue) {
      input.addEventListener('input',()=>{
        const active=rangeEdits.get(record.id);
        if (transition || isLocked(record) || capture?.record===record || (active && active.input!==input)) {
          record.refreshRow();
          return;
        }
        if (!active) rangeEdits.set(record.id,{input,before:valueOf(record)});
        change(record,toValue(Number(input.value)));
      });
      const end=committed=>{
        const active=rangeEdits.get(record.id);
        if (active?.input!==input) return;
        rangeEdits.delete(record.id);
        completeEdit(record,active.before,committed);
      };
      input.addEventListener('change',()=>end(true));
      input.addEventListener('pointercancel',()=>end(false));
    }

    function renderRow(record,kind,showButtonContext) {
      const row=html('div',null,{class:'artwork-row','data-control-id':record.id,'data-kind':kind});
      const editor=html('div',null,{class:'artwork-row-control'});
      const labelText=panelLabel(record);
      const rowTitle=html('span',labelText,{class:'artwork-row-title',title:record.label});
      const readout=html('output','',{class:'artwork-value'});
      if (!['button','switch','part','gain-example'].includes(kind)) row.append(rowTitle);
      if (record.powerSource || record.featureSource || record.lockedBy) {
        record.inputGuard=html('fieldset',null,{class:'artwork-input-guard','aria-label':labelText});
        record.inputGuard.append(editor);
        row.append(record.inputGuard);
      } else row.append(editor);
      if ((record.featureSource && record.inspectorOnly) || kind==='gain-example') {
        record.lockNote=html('small',null,{class:'artwork-lock-note',hidden:''});
        row.append(record.lockNote);
      }
      switch (kind) {
        case 'gain-example': {
          const stepHelp=html('p','0–74 dB · 1 dB씩 · 설명서용 예시',{class:'artwork-group-note'});
          const warning=html('small','0–74 사이 정수값을 입력하세요.',{role:'alert',hidden:''});
          editor.append(stepHelp);
          const current = ()=>valueOf(record) || emptyGainExample;
          function setLevel(channel,level) {
            if (!gainLevel(level)) {
              warning.hidden=false;
              record.refreshRow();
              return;
            }
            warning.hidden=true;
            const previous=current();
            const channels=[...previous.channels];
            channels[channel]=level;
            applyValue(record,{channels,focus:channel,pinned:previous.focus===channel && previous.pinned});
          }
          const fields=[0,1].map(channel=>{
            const name='MIC '+(channel+1);
            const show=button(name,()=>setLevel(channel,current().channels[channel] ?? 0));
            show.setAttribute('aria-label',name+' 게인 예시 표시');
            const decrease=button('−1',()=>setLevel(channel,(current().channels[channel] ?? 0)-1));
            decrease.setAttribute('aria-label',name+' 게인 1 dB 감소');
            const entry=html('input',null,{type:'number',min:'0',max:'74',step:'1',
              inputmode:'numeric',placeholder:'—','aria-label':name+' 게인 예시 dB'});
            entry.addEventListener('change',()=>setLevel(channel,entry.valueAsNumber));
            const increase=button('+1',()=>setLevel(channel,(current().channels[channel] ?? 0)+1));
            increase.setAttribute('aria-label',name+' 게인 1 dB 증가');
            const inputs=html('div',null,{class:'artwork-gain-example-inputs'});
            inputs.append(show,decrease,entry,increase);
            editor.append(inputs);
            return {show,decrease,entry,increase};
          });
          const focus=html('output',null,{class:'artwork-gain-example-status','aria-live':'polite'});
          const pin=button('SELECT 고정',()=>changeGainFocus(record,'pin'));
          const back=button('BACK 닫기',()=>changeGainFocus(record,'dismiss'));
          const view=button('LCD 예시 보기',()=>{
            const lcd=records.get(record.gainExampleLCD);
            if (!lcd) return;
            zoomed=false;
            activeRegion=regions.find(area=>area.targets.includes(lcd)) || null;
            showPane('drawing');
            select(lcd.id,true);
          });
          const actions=html('div',null,{class:'artwork-gain-example-actions'});
          actions.append(pin,back,view);
          editor.append(warning,focus,actions);
          record.refreshRow=()=>{
            const value=current();
            for (const [channel,field] of fields.entries()) {
              const level=value.channels[channel];
              field.entry.value=level ?? '';
              field.decrease.disabled=(level ?? 0)===0;
              field.increase.disabled=level===74;
              field.show.setAttribute('aria-pressed',String(value.focus===channel));
            }
            pin.disabled=value.focus===null || value.pinned;
            back.disabled=view.disabled=value.focus===null;
            focus.textContent=value.focus===null ? '' : 'MIC '+(value.focus+1)+' · '+formatGain(value.channels[value.focus])
              +' · '+(value.pinned?'포커스 고정':'채널 포커스');
          };
          break;
        }
        case 'momentary-selector': {
          const stops=html('div',null,{class:'artwork-rocker-positions',role:'group','aria-label':labelText,'data-axis':'x'});
          const ends=[0,2].map(position=>{
            const end=html('button',record.selectorLabels[position],{type:'button',
              title:'누르는 동안 작동 · 누른 상태에서 ⌘S 또는 Ctrl+S로 SVG 저장'});
            end.addEventListener('pointerdown',event=>{
              if (event.button!==0 || !beginPress(record,{pointerId:event.pointerId,position})) return;
              select(record.id,false);
              end.setPointerCapture(event.pointerId);
            });
            for (const type of ['pointerup','pointercancel','lostpointercapture']) {
              end.addEventListener(type,finishPressPointer);
            }
            end.addEventListener('keydown',event=>{
              if (['Enter',' '].includes(event.key)) {
                event.preventDefault();
                if (!event.repeat) beginPress(record,{key:event.key,position});
              }
            });
            end.addEventListener('keyup',finishPressKey);
            end.addEventListener('blur',()=>finishPressKey());
            return end;
          });
          stops.append(ends[0],readout,ends[1]);
          editor.append(stops);
          record.refreshRow=()=>{
            const position=shown(record);
            readout.textContent=record.selectorLabels[position];
            ends.forEach((end,index)=>end.setAttribute('aria-pressed',String(position===index*2)));
          };
          break;
        }
        case 'selector': {
          if (record.inspectorOnly) {
            const chooser=html('select',null,{'aria-label':labelText});
            record.selectorLabels.forEach((label,index)=>chooser.append(html('option',label,{value:index})));
            editor.append(chooser);
            chooser.addEventListener('change',()=>applyValue(record,Number(chooser.value)));
            record.refreshRow=()=>{chooser.value=shown(record);};
            break;
          }
          const previous=button('−',()=>stepSelector(record,-1));
          const next=button('+',()=>stepSelector(record,1));
          previous.setAttribute('aria-label',labelText+' 이전');
          next.setAttribute('aria-label',labelText+' 다음');
          if (record.selectorLockHoldMs!==null) {
            for (const [direction,end] of [[-1,previous],[1,next]]) {
              end.title='짧게 눌러 단계 이동 · 2초 눌러 잠금 또는 해제';
              end.addEventListener('pointerdown',event=>{
                if (event.button===0 && beginPress(record,{pointerId:event.pointerId,direction})) {
                  event.preventDefault();
                  end.setPointerCapture(event.pointerId);
                }
              });
              for (const type of ['pointerup','pointercancel','lostpointercapture']) {
                end.addEventListener(type,finishPressPointer);
              }
              end.addEventListener('click',event=>{
                if (event.detail>0) event.stopImmediatePropagation();
              },true);
              end.addEventListener('keydown',event=>{
                if (['Enter',' '].includes(event.key)) {
                  event.preventDefault();
                  if (!event.repeat) beginPress(record,{key:event.key,direction});
                }
              });
              end.addEventListener('keyup',finishPressKey);
              end.addEventListener('blur',()=>finishPressKey());
            }
          }
          const steps=html('div',null,{class:'artwork-rocker-positions',role:'group','aria-label':labelText,'data-axis':'x'});
          steps.append(previous,readout,next);
          editor.append(steps);
          record.refreshRow=()=>{
            const current=shown(record);
            readout.textContent=record.selectorLabels[current]+(selectorLocked(record)?' · 잠금':'');
            const canUnlock=record.selectorLockHoldMs!==null;
            previous.disabled=!canUnlock && (selectorLocked(record) || current===0);
            next.disabled=!canUnlock && (selectorLocked(record) || current===record.selectorLabels.length-1);
          };
          break;
        }
        case 'fader': case 'dial': {
          const fader=kind==='fader';
          const steps=record.positions?.length || record.detents;
          const bounded=kind==='dial' && record.angleRange;
          const unverified=kind==='dial' && !bounded && !steps && record.rotationMode!=='relative';
          const range=html('input',null,{type:'range',min:steps?'1':'0',max:steps || (fader||bounded?'100':'359'),step:'1',
            'aria-label':record.label+(steps?' 단계':fader||bounded?' 위치':' 도면 회전')});
          if (unverified) range.title='그림 회전 · 실물 조작 범위 미확인';
          editor.append(range,readout);
          record.refreshRow=()=>{
            const current=shown(record);
            const value=record.positions?closestPosition(record.positions,current)+1
              : steps?stopIndex(record,current)+1:fader?Math.round(fraction(record,current)*100)
                :bounded?Math.round(dialPosition(record,current)*100):Math.floor(current);
            range.value=value;
            readout.textContent=record.positionLabels?.[value-1] ?? (steps?`${value} / ${steps}`:value+(fader||bounded?'%':'°'));
            setAttr(range,'aria-valuetext',record.positionLabels?.[value-1] ??
              (unverified ? `${value}° · 실물 조작 범위 미확인` : null));
          };
          bindRange(record,range,input=>{
            if (record.positions) return record.positions[input-1];
            if (steps) return stopAngle(record,input-1);
            if (bounded) {
              const [min,max]=record.angleRange;
              return min+(max-min)*input/100;
            }
            if (!fader) return input;
            const distance=input*(record.max-record.min)/100;
            return record.axis==='x'?record.min+distance:record.max-distance;
          });
          break;
        }
        case 'button': {
          if (record.momentary) {
            const fixed=html('input',null,{type:'checkbox','aria-label':labelText+' 누른 상태로 표시'});
            const label=html('label',null,{class:'artwork-check'});
            const visibleLabel=showButtonContext ? labelText.replace(/ · 각인 확인 대기$/,'') : labelText+' · 누른 상태로 표시';
            label.append(fixed,html('span',visibleLabel));
            editor.append(label);
            fixed.addEventListener('change',()=>applyValue(record,fixed.checked));
            record.refreshRow=()=>{fixed.checked=shown(record);};
            break;
          }
          const press=button(labelText,()=>activate(record));
          press.addEventListener('pointerdown',event=>{
            if (event.button===0 && beginPress(record,{pointerId:event.pointerId})) {
              press.setPointerCapture(event.pointerId);
            }
          });
          for (const type of ['pointerup','pointercancel','lostpointercapture']) {
            press.addEventListener(type,event=>finishPressPointer(event));
          }
          press.addEventListener('keydown',event=>{
            if (['Enter',' '].includes(event.key) && !event.repeat) beginPress(record,{key:event.key});
          });
          press.addEventListener('keyup',finishPressKey);
          press.addEventListener('blur',()=>finishPressKey());
          press.classList.add('artwork-control-toggle');
          editor.append(press);
          let color;
          if (record.capLights) {
            const names={blue:'파랑',cyan:'청록',red:'빨강'};
            color=html('select',null,{'aria-label':record.label+' 점등 색'});
            color.add(new Option('꺼짐','off'));
            for (const name of record.capLights.lamps.keys()) color.add(new Option(names[name] || name,name));
            color.addEventListener('change',()=>applyValue(record,color.value==='off' ? false : color.value));
            editor.append(color);
          }
          record.refreshRow=()=>{
            const active=shown(record);
            if (color) color.value=record.element.dataset.state;
            const duration=pressDuration(record,active);
            press.title=record.locksGroup ? '잠금 2초, 해제 1초 동안 누르기'
              : duration>0 ? `${record.label} · ${duration/1000}초 동안 누르기` : record.label;
            if (!record.clears.length && !record.selectTarget) press.setAttribute('aria-pressed',String(active));
            if (record.alternate.length) {
              const rendition=buttonState(record);
              const role=rendition==='program'?'프로그램':rendition==='transition'?'전환 중':rendition===true?'프리뷰':'';
              press.textContent=role?labelText+' · '+role:labelText;
            }
          };
          break;
        }
        case 'switch': case 'part': {
          if (record.selectionOnly) {
            const locate=button(labelText+' 확대',()=>{
              select(record.id,false);
              setZoom(true);
              if (app.dataset.pane==='controls' && showDrawing.getClientRects().length) {
                showPane('drawing');
                showDrawing.focus({preventScroll:true});
              }
            });
            editor.append(locate);
            record.refreshRow=()=>{};
            break;
          }
          if (record.rocker) {
            const {axis,onAtStart,offLabel,onLabel}=record.rocker;
            const off=button(offLabel,()=>applyValue(record,false));
            const on=button(onLabel,()=>applyValue(record,true));
            off.setAttribute('aria-label',record.label+' '+offLabel);
            on.setAttribute('aria-label',record.label+' '+onLabel);
            const positions=html('div',null,{class:'artwork-rocker-positions',role:'group',
              'aria-label':record.label,'data-axis':axis});
            positions.append(...(onAtStart?[on,off]:[off,on]));
            editor.classList.add('artwork-rocker-control');
            editor.append(rowTitle,positions);
            record.refreshRow=()=>{
              off.setAttribute('aria-pressed',String(!shown(record)));
              on.setAttribute('aria-pressed',String(shown(record)));
            };
            break;
          }
          const isSwitch=kind==='switch';
          const control=html('input',null,{
            type:'checkbox','aria-label':record.label+(isSwitch && !record.followButtonState?' 켜기·끄기':isSwitch?' 위치 바꾸기':' 표시'),
            ...(isSwitch?{role:'switch'}:{}),
          });
          const label=html('label',null,{class:'artwork-check'});
          label.append(control,rowTitle);
          editor.append(label);
          control.addEventListener('change',()=>applyValue(record,control.checked));
          record.refreshRow=()=>{control.checked=shown(record);};
          break;
        }
        case 'joystick': {
          const sliders={};
          for (const [axis,name] of [['x','좌우'],['y','상하']]) {
            const range=html('input',null,{type:'range',min:-record.radius,max:record.radius,step:0.1,
              'aria-label':record.label+' '+name+' 위치'});
            const label=html('label',name);
            label.append(range);
            editor.append(label);
            sliders[axis]=range;
            bindRange(record,range,input=>({...shown(record),[axis]:input}));
          }
          const reset=button('중앙으로',()=>applyValue(record,{x:0,y:0}));
          editor.append(reset);
          record.refreshRow=()=>{
            const value=shown(record);
            sliders.x.value=value.x;
            sliders.y.value=value.y;
            reset.disabled=!(value.x||value.y);
          };
          break;
        }
        case 'indicator': {
          const on=html('input',null,{type:'checkbox','aria-label':record.label+' 점등'});
          const color=html('input',null,{type:'color','aria-label':record.label+' 색',title:'표시등 색'});
          const onLabel=html('label','점등',{class:'artwork-check'});
          onLabel.prepend(on);
          editor.append(onLabel,color);
          on.addEventListener('change',()=>applyValue(record,{on:on.checked,color:color.value}));
          color.addEventListener('change',()=>applyValue(record,{on:shown(record).on,color:color.value}));
          record.refreshRow=()=>{const value=shown(record); on.checked=value.on; color.value=value.color;};
          break;
        }
        case 'display': {
          const field=html('input',null,{type:'text',maxlength:120,
            placeholder:record.displayAnnotation?'설명서용 문구':'화면 문구',
            'aria-label':record.displayAnnotation?record.label:record.label+(record.label.endsWith(' 화면')?' 문구':' 화면 문구')});
          editor.append(field);
          record.field=field;
          field.addEventListener('change',()=>applyValue(record,field.value));
          record.refreshRow=()=>{field.value=valueOf(record) ?? (record.target.localName==='text'?record.text:'');};
          break;
        }
      }
      row.dataset.current=String(record.id===selected);
      record.row=row;
      record.refreshRow();
      refreshInputLock(record);
      return row;
    }

    function renderControls() {
      const rows=new Map(controlGroups.map(([kind])=>[kind,[]]));
      for (const record of records.values()) rows.get(panelKind(record)).push(record);
      for (const [kind,label] of controlGroups) {
        const entries=rows.get(kind);
        if (!entries.length) continue;
        const group=html('details',null,{class:'artwork-group','data-kind':kind});
      group.open=kind==='gain-example' || entries.some(record=>record.id===selected) || kind!=='part' && records.size<=30;
        const body=html('div',null,{class:'artwork-group-body'});
        const showButtonContext=kind==='button' && entries.every(record=>record.momentary && panelLabel(record).endsWith(' · 각인 확인 대기'));
        if (kind==='button' && entries.some(record=>panelLabel(record).length>18)) group.dataset.longLabels='';
        if (showButtonContext) body.append(html('p','각인 확인 대기 · 선택한 버튼을 누른 상태로 표시',{class:'artwork-group-note'}));
        for (const record of entries) {
          record.group=group;
          body.append(renderRow(record,kind,showButtonContext));
        }
        group.append(html('summary',label),body);
        groups.append(group);
        categories.set(kind,{group,entries,label});
      }
      inspector.hidden=!records.size;
      panes.hidden=inspector.hidden;
    }

    function listOptions() {
      const query=filter.value.trim().toLocaleLowerCase();
      const options=[];
      let visible=0;
      for (const {group,entries,label} of categories.values()) {
        const choices=html('optgroup',null,{label});
        let matching=0;
        for (const record of entries) {
          const matches=!query || `${record.label} ${record.id}`.toLocaleLowerCase().includes(query);
          record.row.hidden=!matches;
          if (matches) matching++;
          if (record.kind!=='gain-example' && (matches || record.id===selected)) {
            choices.append(html('option',panelLabel(record),{value:record.id}));
          }
        }
        if (matching && query) group.open=true;
        group.hidden=!matching;
        visible+=matching;
        if (choices.children.length) options.push(choices);
      }
      empty.hidden=visible>0;
      controlSelect.replaceChildren(...options);
      controlSelect.value=selected;
    }

    function select(id,focus) {
      const record = records.get(id);
      if (!record) return;
      if (record.row.hidden && focus) {
        filter.value='';
        listOptions();
      }
      if (!record.group.hidden) record.group.open=true;
      if (id !== selected) {
        const previous=records.get(selected);
        previous?.hit?.setAttribute('tabindex','-1');
        if (previous) previous.row.dataset.current='false';
        selected=id;
        record.hit?.setAttribute('tabindex','0');
        record.row.dataset.current='true';
        if (![...controlSelect.options].some(option=>option.value===id)) listOptions();
        controlSelect.value=id;
        options.onSelectionChange?.(id);
      }
      if (activeRegion && !inRegion(record,activeRegion)) activeRegion=null;
      if (zoomed || regions.length) updateDrawingView();
      if (focus) record.hit?.focus({preventScroll:true});
      updateButtons();
    }

    function setZoom(value) {
      zoomed=Boolean(value && records.has(selected));
      updateDrawingView();
    }

    function inRegion(record,area) {
      const box=region(record.element,svg);
      if (!box) return false;
      const center=area.axis==='x' ? box.x+box.width/2 : box.y+box.height/2;
      return center>=area.start && center<=area.end;
    }

    function showWholeRegionLabels(area) {
      if (labelRegion===area) return;
      for (const text of clippedLabels) text.removeAttribute('data-artwork-cropped-label');
      clippedLabels=[];
      labelRegion=area;
      if (!area) return;
      for (const text of svg.querySelectorAll('text')) {
        if (text.closest('defs') || !text.getCTM()) continue;
        const box=region(text,svg);
        const start=box[area.axis];
        const end=start+(area.axis==='x' ? box.width : box.height);
        if (end>area.start && start<area.end && (start<area.start-.3 || end>area.end+.3)) {
          text.setAttribute('data-artwork-cropped-label','');
          clippedLabels.push(text);
        }
      }
    }

    function updateDrawingView() {
      const view=zoomed ? crop(svg,records.get(selected)).join(' ') : activeRegion?.view || originalView;
      svg.setAttribute('viewBox',view);
      app.style.setProperty('--artwork-aspect',drawingAspect(view));
      app.toggleAttribute('data-zoomed',zoomed);
      zoom.textContent=zoomed ? activeRegion ? '구역 보기' : '전체 보기' : '부품 확대';
      zoom.setAttribute('aria-pressed',String(zoomed));
      showWholeRegionLabels(zoomed ? null : activeRegion);
      for (const record of records.values()) syncHitVisibility(record);
      stage.setAttribute('aria-label',activeRegion ? title+' · '+activeRegion.label+' 조작 그림' : title+' 조작 그림');
      for (const [area,control] of regionButtons) control.setAttribute('aria-pressed',String(activeRegion===area));
    }

    function renderRegionNavigation() {
      if (!regions.length) return;
      for (const area of [null,...regions]) {
        const control=button(area?.label || '전체',()=>{
          if (capture || press || rangeEdits.size) return;
          activeRegion=area;
          zoomed=false;
          const current=records.get(selected);
          if (area && (!current || !inRegion(current,area))) {
            const record=area.targets.find(target=>target.hit) || area.targets[0];
            select(record.id,false);
          }
          updateDrawingView();
        });
        regionButtons.set(area,control);
        regionNav.append(control);
      }
      regionNav.hidden=false;
      updateDrawingView();
    }

    const saveStem=fileName(options.fileStem || title);
    function fileName(label) { return label.replace(/[\\/:*?"<>|]+/g,'-'); }

    function saveDrawing(part, snapshot=stateForExport(), suffix=part?'__'+part:'__edited') {
      try {
        download(exportSVG({source,controls,initialState:snapshot,part}),saveStem+suffix+'.svg');
        status.textContent='SVG를 저장했습니다.';
      } catch (error) { status.textContent=error.message; }
    }

    function moveHit(record,initialBox) {
      if (!record.hit) return;
      const box=initialBox || region(record.rocker?.cap || record.element,svg);
      if (!box) return;
      const pad=Math.min(1.5,Math.max(box.width,box.height)*.12);
      for (const [name,value] of Object.entries({x:box.x-pad,y:box.y-pad,width:Math.max(2,box.width+pad*2),height:Math.max(2,box.height+pad*2)})) {
        record.hit.setAttribute(name,value);
      }
      syncHitVisibility(record);
      if (record.kind==='fader') {
        const current=shown(record);
        const step=record.positions && closestPosition(record.positions,current);
        record.hit.setAttribute('aria-valuenow',record.positions?step+1:number(fraction(record,current)*100));
        setAttr(record.hit,'aria-valuetext',record.positionLabels?.[step]);
      }
      if (record.kind==='dial') {
        const current=shown(record);
        const value=record.detents?stopIndex(record,current)+1:record.angleRange?number(dialPosition(record,current)*100):current;
        record.hit.setAttribute('aria-valuenow',value);
      }
      if (record.kind==='selector') {
        const current=shown(record);
        record.hit.setAttribute('aria-valuenow',current+1);
        record.hit.setAttribute('aria-valuetext',record.selectorLabels[current]);
      }
      if (panelKind(record)==='switch') record.hit.setAttribute('aria-checked',String(shown(record)));
      else if (record.kind==='indicator' || record.kind==='button' && !record.clears.length && !record.selectTarget) {
        const pressed=record.kind==='button'
          ? shown(record) || (record.momentary && press?.record===record)
          : shown(record).on;
        record.hit.setAttribute('aria-pressed',String(pressed));
      }
    }

    function syncHitVisibility(record) {
      const hit=record.hit;
      if (!hit) return;
      const view=svg.viewBox.baseVal;
      const center=(position,length)=>Number(hit.getAttribute(position))+Number(hit.getAttribute(length))/2;
      const x=center('x','width'), y=center('y','height');
      const outside=(zoomed || Boolean(activeRegion)) &&
        (x<view.x || x>view.x+view.width || y<view.y || y>view.y+view.height);
      const focused=svg.ownerDocument.activeElement===hit;
      setAttr(hit,'aria-hidden',outside && !focused ? 'true' : null);
      hit.setAttribute('tabindex',!outside && record.id===selected ? '0' : '-1');
    }

    for (const [id,record] of records) if (Object.hasOwn(state.values,id)) {
      paint(record,state.values[id]);
      paintPoweredCaption(record,records,state.values);
    }
    const selectorChannels=new Set([...records.values()].map(record=>record.selectorChannel).filter(Boolean));
    for (const channel of selectorChannels) paintSelectorChannel(records,state.values,channel);
    for (const [id,group] of layers) paintPowerLayers(group,records.get(id),state.values);

    const hiddenLayerLabels=new WeakMap();
    function syncLayerLabel(layer) {
      const opacity=layer.getAttribute('opacity');
      const hidden=opacity!==null && Number(opacity)===0;
      if (hidden && !hiddenLayerLabels.has(layer)) {
        if (layer.closest('defs,[data-artwork-ui]') ||
            !layer.matches('text,[aria-label]') && !layer.querySelector('text,[aria-label]')) return;
        hiddenLayerLabels.set(layer,layer.getAttribute('aria-hidden'));
        layer.setAttribute('aria-hidden','true');
      } else if (!hidden && hiddenLayerLabels.has(layer)) {
        setAttr(layer,'aria-hidden',hiddenLayerLabels.get(layer));
        hiddenLayerLabels.delete(layer);
      }
    }
    svg.querySelectorAll('[opacity]').forEach(syncLayerLabel);
    const layerObserver=new MutationObserver(changes=>{
      for (const layer of new Set(changes.map(change=>change.target))) syncLayerLabel(layer);
    });
    layerObserver.observe(svg,{subtree:true,attributes:true,attributeFilter:['opacity']});
    const ordered=[...records.values()].map(record=>({record,box:region(record.rocker?.cap || record.element,svg)})).filter(({box})=>box);
    ordered.sort((a,b)=>b.box.width*b.box.height-a.box.width*a.box.height);
    for (const {record,box} of ordered) {
      if (record.inspectorOnly) continue;
      const continuous=record.kind==='fader'||record.kind==='dial';
      const role=continuous||record.kind==='selector'?'slider':record.kind==='joystick'?'group':panelKind(record)==='switch'?'switch':'button';
      const hit=vector('rect',{fill:'transparent',stroke:'none','pointer-events':'all','data-artwork-target':record.id,'data-artwork-kind':record.kind,
        tabindex:record.id===selected?'0':'-1',role,'aria-label':record.label});
      if (record.kind==='joystick') hit.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight ArrowUp ArrowDown Home');
      if (record.rocker) hit.setAttribute('aria-keyshortcuts',[...record.rocker.keys,'Space'].join(' '));
      if (record.kind==='selector') {
        hit.setAttribute('aria-valuemin','1');
        hit.setAttribute('aria-valuemax',record.selectorLabels.length);
        hit.setAttribute('aria-keyshortcuts',record.selectorMomentary ? record.selectorKeys.join(' ') : 'ArrowLeft ArrowRight ArrowUp ArrowDown Home End');
      }
      if (continuous) {
        const steps=record.positions?.length || record.detents;
        hit.setAttribute('aria-valuemin',steps?'1':'0');
        hit.setAttribute('aria-valuemax',steps || (record.kind==='dial'&&!record.angleRange?'359.99':'100'));
        if (record.kind==='fader') hit.setAttribute('aria-orientation',record.axis==='x'?'horizontal':'vertical');
      }
      record.hit=hit;
      moveHit(record,box);
      overlay.append(hit);
    }

    function pointerIn(target,event) {
      const local=options.pointerOnPanel?.(event);
      if(local)return local.matrixTransform(target.getCTM().inverse());
      return new DOMPoint(event.clientX,event.clientY).matrixTransform(target.getScreenCTM().inverse());
    }

    function recordAt(event) { return records.get(event.target.closest?.('[data-artwork-target]')?.dataset.artworkTarget); }

    function stepSelector(record,delta) {
      const current=shown(record);
      applyValue(record,limit(current+delta,0,record.selectorLabels.length-1));
    }

    function activate(record,event) {
      if (record.selectorMomentary || record.selectorLock) return;
      const reason=lockReason(record);
      if (reason) {
        status.textContent=reason;
        return;
      }
      if (record.kind==='selector' && event?.detail>0) {
        const point=pointerIn(svg,event);
        const side=record.selectorZones.findIndex(node=>{
          const box=region(node,svg);
          return box && point.x>=box.x && point.x<=box.x+box.width &&
            point.y>=box.y && point.y<=box.y+box.height;
        });
        if (side>=0) stepSelector(record,side===0?-1:1);
      }
      if (record.kind==='button') {
        if (record.momentary || record.locksGroup || record.holdOnMs!==null || record.holdCommandMs!==null) return;
        if (record.rocker && !record.rocker.clickToggles && event?.detail>0) {
          const {axis,cap,onAtStart}=record.rocker;
          const box=region(cap,svg);
          if (box) {
            const middle=box[axis]+box[axis==='x'?'width':'height']/2;
            const start=pointerIn(svg,event)[axis]<middle;
            applyValue(record,start===onAtStart);
          }
        } else if (record.busSwap.length===2) startBusSwap(record);
        else if (record.lightTransition) changeProgram(record);
        else if (record.clears.length || record.selectTarget) runButtonCommand(record);
        else applyValue(record,record.lightGroup ? true : !shown(record));
      }
      if (record.kind==='indicator') {
        const indicator=shown(record);
        applyValue(record,{...indicator,on:!indicator.on});
      }
      if (record.kind==='display' && record.field) {
        if (panes.getClientRects().length) showPane('controls');
        record.field.focus();
      }
    }

    overlay.addEventListener('pointerdown',event=>{
      const record=recordAt(event);
      if (!record || event.button!==0 || capture || transition || isLocked(record) || rangeEdits.has(record.id)) return;
      if (record.rocker) event.preventDefault();
      const gesture={pointerId:event.pointerId};
      if (record.selectorMomentary || record.selectorLock) {
        const side=record.selectorZones.findIndex(node=>{
          if (!node) return false;
          const point=pointerIn(node,event);
          const box=node.getBBox();
          return point.x>=box.x && point.x<=box.x+box.width && point.y>=box.y && point.y<=box.y+box.height;
        });
        if (side<0) return;
        if (record.selectorMomentary) gesture.position=side*2;
        else gesture.direction=side===0?-1:1;
        event.preventDefault();
      }
      if (beginPress(record,gesture)) {
        select(record.id,true);
        record.hit.setPointerCapture(event.pointerId);
        return;
      }
      if (press) return;
      if (!['dial','fader','joystick'].includes(record.kind)) return;
      event.preventDefault();
      select(record.id,true);
      const target=record.target.parentElement;
      const point=pointerIn(target,event);
      const box=region(record.target,target);
      const center=record.kind==='dial'
        ? new DOMPoint(record.cx,record.cy).matrixTransform(target.getCTM().inverse().multiply(record.target.getCTM()))
        : {x:box.x+box.width/2,y:box.y+box.height/2};
      const initialAngle=Math.atan2(point.y-center.y,point.x-center.x)*180/Math.PI;
      capture={record,id:event.pointerId,before:valueOf(record),target,point,center,previous:initialAngle,value:shown(record)};
      record.hit.setPointerCapture(event.pointerId);
      updateButtons();
    });
    overlay.addEventListener('touchstart',event=>{


      const record=recordAt(event);
      if (record && (capture?.record===record || press?.record===record && (record.selectorMomentary || record.selectorLock))) {
        event.preventDefault();
      }
    },{passive:false});
    overlay.addEventListener('pointermove',event=>{
      if (event.pointerId!==capture?.id) return;
      const {record,target,center}=capture;
      const point=pointerIn(target,event);
      if (record.kind==='fader') change(record,capture.value+point[record.axis]-capture.point[record.axis]);
      else if (record.kind==='joystick') change(record,{x:capture.value.x+point.x-capture.point.x,y:capture.value.y+point.y-capture.point.y});
      else if (record.rotary?.axis) {
        const axis=record.rotary.axis;
        const distance=record.detents ? Math.max(10,Math.min(record.rotary.pitch,24))*record.detents : record.rotary.pitch*4;
        const next=capture.value+(point[axis]-capture.point[axis])*360/distance;
        if (record.angleRange) {
          capture.value=boundedAngle(record,next);
          capture.point=point;
          change(record,capture.value);
        } else change(record,next);
      } else {
        const current=Math.atan2(point.y-center.y,point.x-center.x)*180/Math.PI;
        const next=capture.value+(current-capture.previous+540)%360-180;
        capture.value=record.angleRange?boundedAngle(record,next):next;
        capture.previous=current;
        change(record,capture.value);
      }
    });
    function finish(event,committed) {
      finishPressPointer(event);
      if (event.pointerId!==capture?.id) return;
      const {record,before}=capture;
      capture=null;
      completeEdit(record,before,committed);
    }
    overlay.addEventListener('pointerup',event=>finish(event,true));
    overlay.addEventListener('pointercancel',event=>finish(event,false));
    overlay.addEventListener('lostpointercapture',event=>finish(event,false));
    function finishPressPointer(event) {
      if (press?.pointerId===event.pointerId) releasePress(event.type==='pointerup');
    }
    function finishPressKey(event) {
      if (press?.key && (!event || event.key===press.key)) releasePress(event?.type==='keyup');
    }
    overlay.addEventListener('keyup',finishPressKey);
    overlay.addEventListener('focusout',()=>finishPressKey());
    window.addEventListener('blur',()=>releasePress(),{signal:eventLifetime.signal});
    overlay.addEventListener('click',event=>{
      const record=recordAt(event);
      if (!record) return;
      select(record.id,true);
      activate(record,event);
    });
    overlay.addEventListener('focusin',event=>{
      const record=recordAt(event);
      if (record) select(record.id,false);
    });
    overlay.addEventListener('focusout',event=>{
      const record=recordAt(event);
      if (record) queueMicrotask(()=>syncHitVisibility(record));
    });
    overlay.addEventListener('keydown',event=>{
      const record=recordAt(event);
      if (!record) return;
      const named={ArrowUp:1,ArrowDown:-1,ArrowRight:1,ArrowLeft:-1,PageUp:10,PageDown:-10};
      const direction=named[event.key];
      if (record.selectorMomentary) {
        const side=record.selectorKeys.indexOf(event.key);
        if (side>=0) {
          event.preventDefault();
          if (!event.repeat) beginPress(record,{key:event.key,position:side*2});
        }
      } else if (record.selectorLock && ['ArrowLeft','ArrowRight'].includes(event.key)) {
        event.preventDefault();
        if (!event.repeat) beginPress(record,{key:event.key,direction:event.key==='ArrowLeft'?-1:1});
      } else if (record.rocker?.keys.includes(event.key)) {
        event.preventDefault();
        applyValue(record,(event.key===record.rocker.keys[0])===record.rocker.onAtStart);
      } else if (record.kind==='selector' && (direction || ['Home','End'].includes(event.key))) {
        event.preventDefault();
        if (event.key==='Home' || event.key==='End') {
          applyValue(record,event.key==='Home'?0:record.selectorLabels.length-1);
        } else stepSelector(record,Math.sign(direction));
      } else if (record.kind==='joystick' && (event.key==='Home' || event.key.startsWith('Arrow'))) {
        event.preventDefault();
        const deltas={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
        const [dx,dy]=deltas[event.key] || [0,0];
        const {x,y}=shown(record);
        applyValue(record,event.key==='Home'?{x:0,y:0}:{x:x+dx,y:y+dy});
      } else if (['dial','fader'].includes(record.kind) && (direction || ['Home','End'].includes(event.key))) {
        event.preventDefault();
        if (record.positions) {
          const step=event.key==='Home'?0:event.key==='End'?record.positions.length-1:
            closestPosition(record.positions,shown(record))+direction;
          applyValue(record,record.positions[limit(step,0,record.positions.length-1)]);
        } else if (record.detents) {
          const step=event.key==='Home'?0:event.key==='End'?record.detents-1:stopIndex(record,shown(record))+direction;
          applyValue(record,stopAngle(record,limit(step,0,record.detents-1)));
        } else if (record.kind==='dial') {
          const [min,max]=record.angleRange || [0,359.99];
          applyValue(record,event.key==='Home'?min:event.key==='End'?max:shown(record)+direction*5);
        } else {
          const positive=record.axis==='x';
          const start=positive?record.min:record.max, end=positive?record.max:record.min;
          const value=event.key==='Home'?start:event.key==='End'?end:shown(record)+direction*(end-start)/100;
          applyValue(record,value);
        }
      } else if (['Enter',' '].includes(event.key) && !event.repeat) {
        event.preventDefault();
        beginPress(record,{key:event.key});
        activate(record);
      }
    });
    const onShortcut=event=>{
      const key=event.key.toLowerCase();
      if ((event.metaKey||event.ctrlKey) && key==='s' && (press?.record.selectorMomentary || press?.record.momentary || press?.selectorLockSignal)) {
        event.preventDefault();
        if (!event.repeat) saveDrawing();
        return;
      }
      if (!(event.metaKey||event.ctrlKey) || !['z','y'].includes(key) || event.target.matches('input[type="text"],input[type="search"]')) return;
      event.preventDefault();
      if (event.shiftKey || key==='y') transfer('forward','back');
      else transfer('back','forward');
    };
    app.addEventListener('keydown',onShortcut);
    if (stageHost) stage.addEventListener('keydown',onShortcut);
    function selectInspectorRecord(event) {
      const id=event.target.closest('[data-control-id]')?.dataset.controlId;
      if (id && records.get(id)?.kind!=='gain-example') select(id,false);
    }
    groups.addEventListener('focusin',event=>{

      if (!app.hasAttribute('data-pointer-input')) selectInspectorRecord(event);
    });
    groups.addEventListener('click',event=>{
      if (event.target.closest('button,input,select')) selectInspectorRecord(event);
    });
    groups.addEventListener('change',selectInspectorRecord);
    controlSelect.addEventListener('change',()=>{
      select(controlSelect.value,false);
      const row=records.get(selected)?.row;
      if (row && !row.hidden) row.scrollIntoView({block:'nearest',inline:'nearest'});
    });
    filter.addEventListener('input',listOptions);
    renderControls();
    listOptions();
    renderRegionNavigation();
    updateButtons();
    if (measuring) {
      stageHost.replaceChildren(stage);
      measuring.remove();
    }
    return {
      stage,svg,toolbar,
      getState:finishedState,
      getSelected:()=>selected,
      selectControl:id=>select(id,false),
      serializeSVG:part=>exportSVG({source,controls,initialState:stateForExport(),part}),
      destroy:()=>{
        clearTimeout(transition);
        releasePress();
        eventLifetime.abort();
        layerObserver.disconnect();
        stage.remove();
        app.remove();
      },
    };
  }

  function normalizeState({source,controls},state) {
    const svg=parse(source);
    const probe=html('div',null,{style:'position:fixed;left:-10000px;width:1000px;visibility:hidden'});
    probe.append(svg);
    document.body.append(probe);
    try {
      return cleanedState(makeRecords(svg,controls),state);
    } finally { probe.remove(); }
  }
  window.ArtworkEditor = {mount,exportSVG,normalizeState};
})();


;

"use strict";

(() => {
  const storagePrefix = "studio3d-studio-3d:artwork:v1:";
  const liveEdits = new Map();
  const decoded = new Map();
  const decoder = new TextDecoder();

  function sourceFor(path) {
    if (decoded.has(path)) return decoded.get(path);
    const uri = window.StudioSceneTextures[path];
    if (!uri) return null;
    const source = decoder.decode(Uint8Array.from(atob(uri.slice(uri.indexOf(",")+1)),byte=>byte.charCodeAt(0)));
    decoded.set(path,source);
    return source;
  }

  function resolve(current,path) {
    if (!current?.item) return null;
    const {asset,item} = current;
    const {drawings} = window.StudioDetailControlData;
    path = [path,asset?.primary,item.drawing].find(path=>drawings[path]);
    if (!path) return null;
    const source = sourceFor(path);
    return source ? {...drawings[path],path,source,title:item.title} : null;
  }

  function stateKey(route,path) {
    return storagePrefix + route.slice(0,3).map(encodeURIComponent).join("/") + "|" + path;
  }

  function readState(key) {
    if (!liveEdits.has(key)) {
      try {
        const saved = localStorage.getItem(key);
        if (saved) liveEdits.set(key,JSON.parse(saved));
      } catch {

      }
    }
    return liveEdits.get(key);
  }

  function storeState(key,state) {
    liveEdits.set(key,state);
    try { localStorage.setItem(key,JSON.stringify(state)); }
    catch {

    }
  }

  const installations = new Map();
  const allowedKeys = new Map();
  for (const room of window.StudioSceneData.rooms) {
    for (const id of room.placements) {
      for (const item of window.StudioSceneData.placements[id].items) {
        const route=[room.id,id,item.id];
        const asset=window.StudioSceneData.assets[item.asset];
        installations.set(route.join("/"),asset);
        for (const {path} of asset.views) allowedKeys.set(stateKey(route,path),path);
      }
    }
  }

  function itemRoute(route) {
    return (Array.isArray(route) ? route : route.split("/")).slice(0,3);
  }

  function readItem(route,path) {
    const ids=itemRoute(route);
    const asset=installations.get(ids.join("/"));
    if (!asset) return;
    const key=stateKey(ids,path || asset.primary);
    return allowedKeys.has(key) ? readState(key) : undefined;
  }

  function hasValues(state) {
    return Boolean(Object.keys(state?.values || {}).length || Object.keys(state?.selectorLocks || {}).length);
  }

  function edited(route) {
    const ids=itemRoute(route);
    const asset=installations.get(ids.join("/"));
    return Boolean(asset?.views.some(view=>hasValues(readState(stateKey(ids,view.path)))));
  }

  function savedSVG(route,path) {
    const ids=itemRoute(route);
    const drawing=path || installations.get(ids.join("/"))?.primary;
    const state=readItem(ids,drawing);
    if (!hasValues(state)) return null;
    const config=window.StudioDetailControlData.drawings[drawing];
    return window.ArtworkEditor.exportSVG({...config,source:sourceFor(drawing),initialState:state});
  }

  function downloadStates() {
    const states={};
    for (const key of allowedKeys.keys()) {
      const state=readState(key);
      if (state?.format==="studio3d-artwork-state" && state.version===1) states[key]=state;
    }
    const snapshot={format:"studio3d-studio-3d",version:1,states};
    const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)],{type:"application/json"}));
    const link=document.createElement("a");
    link.href=url;
    link.download="Studio 3D-3D-편집값.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),3000);
    return Object.keys(states).length;
  }

  function checkedState(path,raw) {
    const state=typeof raw==="string" ? JSON.parse(raw) : raw;
    if (state?.format!=="studio3d-artwork-state" || state.version!==1 ||
        !state.values || typeof state.values!=="object" || Array.isArray(state.values)) {
      throw Error("편집값의 형식이나 버전을 확인하세요.");
    }
    const config=window.StudioDetailControlData.drawings[path];
    const safe=window.ArtworkEditor.normalizeState({...config,source:sourceFor(path)},state);
    if (Object.keys(state.values).some(id=>!Object.hasOwn(safe.values,id)) ||
        Object.keys(state.selectorLocks || {}).some(id=>!Object.hasOwn(safe.selectorLocks || {},id))) {
      throw Error("이 도면과 맞지 않는 조작값이 있습니다.");
    }
    return safe;
  }

  async function importStates(file) {
    if (!file || file.size>8*1024*1024) throw Error("8MB 이하의 편집값 파일을 선택하세요.");
    let source;
    try { source=JSON.parse(await file.text()); }
    catch { throw Error("편집값 JSON 파일을 읽을 수 없습니다."); }

    const states=source?.format==="studio3d-studio-3d" && source.version===1 ? source.states : source;
    if (!states || typeof states!=="object" || Array.isArray(states)) throw Error("편집값을 찾을 수 없습니다.");
    const entries=Object.entries(states);
    if (entries.some(([key])=>!allowedKeys.has(key))) throw Error("알 수 없는 설치 위치나 도면이 있습니다.");
    const changes=entries.map(([key,value])=>[key,checkedState(allowedKeys.get(key),value)]);
    const previous=new Map();
    let persistent=true;
    try {
      for (const [key,value] of changes) {
        previous.set(key,localStorage.getItem(key));
        localStorage.setItem(key,JSON.stringify(value));
      }
    } catch {
      persistent=false;
      for (const [key,value] of Array.from(previous).reverse()) {
        try {
          if (value===null) localStorage.removeItem(key);
          else localStorage.setItem(key,value);
        } catch {  }
      }
    }
    for (const [key,value] of changes) liveEdits.set(key,value);
    return {count:changes.length,persistent};
  }


  function mount(host,{current,route,path,stageHost,fixedView=Boolean(stageHost),focusPart=false,onPreview}) {
    const config = resolve(current,path);
    if (!config) return null;
    const instanceId = stateKey(route,config.path);
    let handle;
    let previewFrame;
    let lastPreview;

    function sendPreview() {
      previewFrame = null;
      if (!onPreview || !handle) return;
      const source = handle.serializeSVG();
      if (source !== lastPreview) {
        lastPreview = source;
        onPreview(source,config);
      }
    }

    handle = window.ArtworkEditor.mount(host,{
      source:config.source,
      controls:config.controls,
      title:config.title,
      compact:true,
      instanceId,
      initialState:readState(instanceId),
      stageHost,
      fixedView,
      onStateChange:state=>{
        storeState(instanceId,state);
        if (onPreview && !previewFrame) previewFrame = requestAnimationFrame(sendPreview);
      },
    });

    const destroy = handle.destroy;
    if (focusPart && current.part) handle.selectControl(current.part.id);
    sendPreview();
    return {
      ...handle,
      config,
      destroy() {


        handle = null;
        destroy();
        if (previewFrame) {
          cancelAnimationFrame(previewFrame);
          const initialState=readState(instanceId);
          const source=window.ArtworkEditor.exportSVG({...config,initialState});
          if (source!==lastPreview) onPreview(source,config);
        }
      },
    };
  }

  window.StudioDetailEditor = {resolve,mount,edited,readItem,savedSVG,downloadStates,importStates};
})();


;

"use strict";
(() => {
  const icons = {
    folder:"M3 19V5h7l2 3h9v11Z M3 10h18",
    download:"M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    upload:"M12 15V3m-5 5 5-5 5 5M4 16v4h16v-4",
    book:"M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1Z M12 6v14",
    back:"M20 12H4m7 7-7-7 7-7",up:"M12 20V4m-7 7 7-7 7 7",down:"M5 9l7 7 7-7",
    plus:"M4 12h16M12 4v16",minus:"M4 12h16",
    focus:"M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6M8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0",
    map:"M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16",
    cube:"M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10",
    eye:"M2 12q10-16 20 0-10 16-20 0ZM9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0"
  };
  document.querySelectorAll("i[data-icon]").forEach(el=>{
    el.setAttribute("aria-hidden","true");
    el.innerHTML='<svg viewBox="0 0 24 24"><path d="'+icons[el.dataset.icon]+'"/></svg>';
  });
  const ink = window.roomInks = {ACT:"#bb5619",LED:"#af3754",M1:"#275cb4",M2:"#7952aa",M3:"#247a54",M4:"#157978",M5:"#157978"};
  const svg = (name,attrs={})=>{
    const node=document.createElementNS("http://www.w3.org/2000/svg",name);
    for(const [key,val] of Object.entries(attrs)) node.setAttribute(key,val);
    return node;
  };

  window.studioDisplayRooms=(rooms,compact)=>{
    if(!compact)return rooms;
    return {...rooms,ACT:{...rooms.ACT,x:-10.9}};
  };




  window.FloorMap = class FloorMap {
    constructor(host,choose,hover) {
      this.host=host;this.route=[];this.compact=true;
      this.choose=choose;
      this.hover=hover;
      this.mobile=matchMedia("(max-width:780px)");
      this.mobile.addEventListener("change",()=>this.show(this.route));
      this.button=document.getElementById("map-toggle");
      this.button.onclick=()=>this.update(!this.expanded);
      new ResizeObserver(()=>document.body.style.setProperty("--map-height",
        document.getElementById("viewport").clientHeight+"px")).observe(document.getElementById("viewport"));
    }
    show(route) {
      this.route=route;
      this.update(!route.length && !this.mobile.matches);
    }
    update(expand) {
      this.expanded=expand;
      document.body.classList.toggle("map-open",expand && this.mobile.matches);
      this.button.setAttribute("aria-expanded",String(expand));
      this.host.hidden=!expand && (this.mobile.matches || this.route.length>1 || !this.route.length);
      this.host.replaceChildren();
      const layout={...window.StudioLayout,rooms:window.studioDisplayRooms(window.StudioLayout.rooms,this.compact)};
      const selected=this.route[0];
      const mini=!expand && layout.rooms[selected];
      const map=svg("svg",{viewBox:"0 0 334 257",role:"group","aria-label":"시설 선택"});
      this.host.append(map);
      const roomNames={"ACT":"시설 A","LED":"시설 B","M1":"시설 C","M2":"시설 D","M3":"시설 E","M4":"시설 E-1","M5":"시설 E-2","UNASSIGNED":"개별 장비"};
      const scale=this.compact?8.05:7.5;
      const pos=(_id,x,z)=>[this.compact?166+x*scale:178+x*scale,125+z*scale];





      const title=document.createElement("span");
      title.className="plan-title";
      title.textContent=mini?"현재 위치":"공간 배치";
      this.host.append(title);
      if(mini){
        map.classList.add("mini");
        map.setAttribute("viewBox","-42 -3 419 267");
      }



      for(const [id,r] of Object.entries(layout.rooms)){
        const [x,z]=pos(id,r.x,r.z);
        const w=r.w*scale,d=r.d*scale;
        const g=svg("g",{class:"map-room",role:"button",tabindex:"0","aria-label":r.title,"data-room":id});
        g.style.setProperty("--floor",r.tint);
        g.style.setProperty("--room-ink",ink[id]);
        if(id===selected)g.setAttribute("aria-current","location");
        g.append(svg("rect",{x:x-w/2,y:z-d/2,width:w,height:d,class:"slab"}));
        for(const f of layout.fixtures.filter(f=>f.room===id&&["partition","desk","green","glass","stage","mirror","screen"].includes(f.kind))){
          g.append(svg("rect",{x:x+f.x*scale-f.w*scale/2,y:z+f.z*scale-f.d*scale/2,width:f.w*scale,height:f.d*scale,
            fill:ink[id],opacity:".35",transform:"rotate("+(-f.yaw*180/Math.PI||0)+" "+(x+f.x*scale)+" "+(z+f.z*scale)+")"}));
        }
        if(r.door){
          const [side,offset]=r.door, vertical=side==="left"||side==="right";
          const dx=vertical?(side==="left"?-w:w)/2:offset*scale;
          const dz=vertical?offset*scale:(side==="back"?-d:d)/2;
          const half=r.opening*scale/2;
          g.append(svg("line",{x1:x+dx-(vertical?0:half),x2:x+dx+(vertical?0:half),y1:z+dz-(vertical?half:0),y2:z+dz+(vertical?half:0),stroke:"#fafbfd","stroke-width":2.3}));
        }
        if(!mini){
          const tx=x,ty=z;
          const label=svg("text",{x:tx,y:ty+4,"text-anchor":"middle"});
          label.textContent=roomNames[id];
          const side=false;
          
          g.append(svg("rect",{x:tx-21,y:ty-9,width:42,height:18,rx:4,fill:"#fff","fill-opacity":".88"}),label);
        }
        g.addEventListener("click",()=>this.choose([id],g));
        g.onkeydown=e=>{if(["Enter"," "].includes(e.key)){e.preventDefault();g.dispatchEvent(new Event("click"));}};
        g.onpointerenter=()=>this.hover(id);
        g.onpointerleave=()=>this.hover("");
        map.append(g);
      }
      const room=layout.rooms[selected];
      this.arrow=null;
      if(room) {
        this.arrow=svg("path",{d:"M0 -10 7 7 0 4 -7 7Z",stroke:"white",fill:"#153eac","stroke-width":1.3,"pointer-events":"none"});
        this.projection=(x,z)=>pos(selected,room.x+x,room.z+z);
        map.append(this.arrow);
        this.direction(...(this.last?.[0]===selected?this.last.slice(1):[0,0,0]));
      }
    }
    direction(x,z,angle){
      if(!this.arrow)return;
      this.last=[this.route[0],x,z,angle];
      const [cx,cy]=this.projection(x,z);
      this.arrow.setAttribute("transform","translate("+cx+" "+cy+") rotate("+angle+")");
    }
    highlight(room){
      this.host.querySelectorAll("[data-room]").forEach(g=>g.toggleAttribute("data-hover",g.dataset.room===room));
    }
  };
})();


;

(function (root) {
  'use strict';
  const rooms = Object.create(null);
  const modes = ['open', 'close'];
  const copy = o => JSON.parse(JSON.stringify(o));


  function room(key) {
    const r = rooms[key] = {devices: {}, steps: {open: {}, close: {}}, order: {}};
    const route = suffix => suffix ? key + '/' + suffix : key;
    function power(id, label, path, detail, end, options = {}) {
      const where = route(path);
      const {control, trigger, kind='power', activate, deactivate} = options;
      r.devices[id] = {
        id, label, route:where, kind, detail, manual:true,
        bindings:control ? [{route:where,control,on:true,off:false}] : [],
        ...(trigger ? {trigger:{route:where,control:trigger}} : {})
      };
      r.steps.open[id] = {id,label:activate || label+' 켜기',detail,route:where,deviceId:id,value:true};
      r.steps.close[id] = {id,label:deactivate || label+' 끄기',detail:end,route:where,deviceId:id,value:false};
      return id;
    }
    function auto(id,label,path,source,detail) {
      r.devices[id]={id,label,route:route(path),kind:'status',detail,manual:false,bindings:[],source};
    }
    function check(mode,id,label,path,detail,guard=false) {
      r.steps[mode][id]={id,label,route:route(path),detail,deviceId:null,value:null,guard};
      return id;
    }
    function plan(open,close) {
      for (const mode of modes) {
        let groups = mode === 'open' ? open : close;
        r.order[mode] = groups.flat();
        groups.forEach((group,i) => [group].flat().forEach(id => {r.steps[mode][id].group=i;}));
      }
    }
    const begin = (path,detail) => check('open','entry','예약과 사용 여부 확인',path,detail);
    const start = (...a) => check('open',...a);
    const end = (...a) => check('close',...a);
    const finish = (path,detail) => end('finish','마감 상태 확인',path,detail);
    return {power,auto,start,end,begin,finish,plan};
  }

  const psq = {kind:'supply',trigger:'sequence-control'};
  const dsp = {kind:'supply',control:'power-toggle'};
  const windowsOff = '시작 메뉴에서 전원 → 시스템 종료를 선택합니다. 본체가 완전히 꺼질 때까지 기다립니다.';
  const macOff = 'Apple 메뉴에서 시스템 종료를 선택합니다. 본체 표시가 꺼졌는지 확인합니다.';
  const dspOff = '컴퓨터 종료를 확인한 뒤 DSP-88S 앞면 POWER를 OFF로 전환합니다.';
  const dspReady = 'START는 표시등입니다. 전압 표시와 순차 점등이 끝났는지 확인합니다.';
  const endSession = '이번에 시작한 녹화와 송출만 중지합니다. 녹화 시간이 멈췄는지 확인합니다.';
  const obsTest = 'OBS 저장 폴더를 확인합니다. 짧게 녹화한 뒤 파일을 열어 영상과 말소리를 확인합니다.';
  const reverse = list => list.slice().reverse();

  {
    const {power,start,end,begin,finish,plan}=room('M1');
    const rack='m1-control', desk='m1-desk-verified', stage='m1-stage-verified';
    const main=power('rack','하단 PSQ-100',rack+'/m1-helvia-psq-100',
      '꺼져 있으면 하단 순차전원기에서 SEQUENCE를 조작합니다.',
      '월판넬과 이번에 켠 장비의 종료를 확인한 뒤 하단 전원을 끕니다.',psq);
    const relay=power('wall','월판넬 전원',rack,
      'PSQ-100 위쪽 월판넬에서 빨간 전원 스위치를 켭니다.','월판넬의 빨간 전원 스위치를 끕니다.');
    const rd=power('rd','R/D CONTROL 3P 연습 회로',rack+'/m1-3p-module',
      '사용 구역과 RD 번호를 대조합니다. 해당 회로만 켜고 바로 위 표시등을 봅니다.',
      '사용한 구역의 로커만 끄고 표시등을 확인합니다. 다른 회로는 유지합니다.');
    const disco=['power','run','p1','p2','p3'].map((control,i)=>{
      const name = ['POWER','RUN/EDIT','P1','P2','P3'][i];
      const mark = '①②③④⑤⑥⑦⑧'[i]+' '+name;
      return power('disco-'+control,'DISCO '+mark,rack+'/m1-disco-240',
        '랙 상단 DISCO 240에서 표시 '+mark+'를 확인하고 조작합니다.',
        i ? '표시 번호를 역순으로 따라 '+mark+'의 마감 상태를 확인합니다.' :
            '조명 작업이 끝났는지 확인하고 DISCO 240의 POWER를 끕니다.',
        {control,kind:i?'status':'power',activate:'DISCO '+mark,deactivate:'DISCO '+mark+(i?' 확인':' 끄기')});
    });
    const [pc,theia,dm3,speaker,camera]=[
      power('pc','송출 PC',desk,'조정 책상에서 송출 PC를 켜고 Windows 바탕화면을 확인합니다.',windowsOff,{deactivate:'송출 PC 정상 종료'}),
      power('theia','THEIA S1',desk,'멀티뷰와 실제 출력 화면을 확인합니다. 꺼져 있으면 전원을 켭니다.','USB 기록이 끝난 뒤 이번에 켠 THEIA를 끕니다.'),
      power('dm3','Yamaha DM3',desk+'/yamaha-dm3','음량을 낮춥니다. 꺼져 있으면 뒤쪽 오른편 전원 버튼을 누르고 화면을 확인합니다.','음량을 낮춘 뒤 이번에 켠 믹서를 끕니다.'),
      power('speaker','모니터 스피커',desk+'/jbl-305p-mkii','음량이 낮은지 확인하고 필요한 스피커를 켭니다.','소리가 멎었는지 확인하고 사용한 스피커를 끕니다.',{control:'power-rocker'}),
      power('camera','AG-CX10',stage+'/panasonic-ag-cx10','LCD를 펼칩니다. 꺼져 있으면 안쪽 POWER를 누릅니다.','카드의 주황색 점멸이 멎으면 POWER를 길게 누릅니다. 본체 표시등이 꺼졌는지 확인합니다.',{trigger:'power-control'})
    ];
    plan([
      begin(rack,'예약과 조정실 상태를 대조합니다. 녹화·송출·다른 사용자 작업 중이면 전원을 유지합니다.'),
      main,start('ready','PSQ-100 시동 확인',rack+'/m1-helvia-psq-100','전압과 채널별 표시를 읽습니다. 지정 채널의 시동이 끝나야 다음 전원을 켭니다.',true),
      relay,rd,...disco,[pc,theia,dm3],speaker,camera,
      [start('video','카메라 출력 대조',stage+'/panasonic-ag-cx10','OBS를 엽니다. THEIA의 PVW에서 구도를 확인합니다. PGM과 OBS 프로그램에 같은 손동작이 나오는지 봅니다.'),
       start('mic','무선 마이크 시험','m1-wireless','수신기와 번호가 같은 송신기를 켜고 음소거를 해제합니다. 말할 때 수신기 → DM3 → OBS 순으로 음량 막대를 확인합니다.'),
       start('remote','미리보기 확인',desk,'미리보기 화면에 시험 영상이 온전히 표시되는지 확인합니다.')],
      start('test','OBS 시험 녹화',desk,obsTest)
    ],[
      end('stop','녹화·송출 중지',desk,endSession+' 캠코더와 THEIA 자체 기록도 확인합니다.',true),
      end('save','기록 사본 재생',desk,'OBS, SD 카드, USB에서 해당 기록을 찾아 복사합니다. 처음과 끝의 영상과 소리를 확인합니다.',true),
       [end('disconnect','미리보기 정리',desk,'재생을 마친 뒤 미리보기를 닫습니다.',true),
       end('mute','음량과 대여품 정리',desk+'/yamaha-dm3','음량을 낮춥니다. 사용한 마이크를 끄고 대여품을 반납합니다.',true)],
      camera,speaker,[dm3,theia,pc],...reverse(disco),rd,relay,main,
      finish(rack,'하단 표시창의 채널 상태를 확인합니다. 유지한 전원과 미해결 사항을 기록합니다.')
    ]);
  }

  {
    const {power,auto,start,end,begin,finish,plan}=room('M2');
    const desk='m2-desk', rack='m2-rack', booth='m2-booth-verified';
    const main=power('rack','하단 DSP-88S',rack+'/midi2-dsp','책상 오른쪽 랙 하단에서 왼쪽 POWER 로커를 ON으로 옮깁니다.',dspOff+' 부스 탁자 장치는 따로 끄지 않습니다.',dsp);
    auto('table','부스 탁자 장치',booth,'rack','파워랙과 함께 동작합니다. 별도 전원 조작이 없습니다.');
    const mac=power('mac','Mac Studio',desk+'/apple-mac-studio','랙 시동이 끝나면 Mac Studio부터 켜고 바탕화면을 확인합니다.',macOff,{deactivate:'Mac Studio 정상 종료'});
    const gear=[
      power('api','API 3124V',rack+'/midi2-api','사용할 프리앰프 전원과 표시등을 확인합니다. 입력 설정은 유지합니다.','이번에 켠 프리앰프의 전원을 끕니다.',{control:'power-switch'}),
      power('motu','MOTU 828',rack+'/midi2-motu','전원을 켜고 화면에서 배정된 입력을 찾습니다.','녹음과 재생을 멈춘 상태에서 MOTU를 끕니다.',{control:'power-switch'}),
      power('dm3','Yamaha DM3',desk+'/midi2-dm3','필요한 믹서를 켜고 화면을 확인합니다.','출력 음량을 낮춘 뒤 믹서를 끕니다.'),
      power('speaker','모니터 스피커',desk+'/neumann-kh-120-ii','음량을 낮춘 뒤 사용할 스피커의 전원을 켭니다.','소리가 멎었는지 확인하고 스피커를 끕니다.',{control:'power-rocker'}),
      power('tv','녹음 부스 TV','m2-booth-tv/housing','부스 TV를 따로 켜고 화면이 보이는지 확인합니다.','TV 전원을 따로 끕니다. 부스 탁자 장치는 그대로 둡니다.')
    ];
    plan([
      begin(rack,'조정실과 부스에 녹음·녹화·송출 작업이 진행 중이면 전원과 설정을 유지합니다.'),
      main,start('ready','랙 시동 완료 확인',rack+'/midi2-dsp',dspReady,true),mac,gear,
      start('input','부스 마이크 시험',booth+'/akg-c414-xls','배정 마이크에 한 문장을 말합니다. 헤드폰 소리와 MOTU 입력 막대를 확인합니다.'),
      [start('logic','Logic Pro 트랙 준비',desk+'/apple-mac-studio','작업 사본을 열고 부스 마이크 트랙의 R을 켭니다. 10초 시험 녹음 후 파형과 말소리를 확인합니다.'),
       start('obs','영상 촬영 여부 확인',desk+'/midi2-atem','영상도 찍을 때는 PTZ에서 카메라 1·2의 구도를 잡고 ATEM에서 화면을 고릅니다. OBS 시험 녹화와 Logic 녹음을 병행합니다.')]
    ],[
      end('stop','녹음·녹화 중지',desk+'/apple-mac-studio','Logic과 OBS에서 이번 기록만 중지합니다. 재생을 멈추고 음량을 낮춥니다.',true),
      end('save','프로젝트와 결과물 확인',desk+'/apple-mac-studio','외부 오디오까지 프로젝트와 함께 복사합니다. 필요하면 WAV를 만듭니다. 복사한 음원과 영상의 소리를 확인합니다.',true),
      reverse(gear),mac,main,finish(booth,'부스 TV와 랙 표시를 확인합니다. 탁자 장치에는 손대지 않습니다.')
    ]);
  }

  {
    const {power,start,end,begin,finish,plan}=room('M3');
    const desk='m3-desk', computer=desk+'/midi3-mac-studio';
    const screen=power('screen','편집 모니터',desk+'/midi3-monitor','모니터를 켜고 Mac에 연결된 입력을 확인합니다.','Mac이 완전히 종료됐는지 확인한 뒤 모니터를 끕니다.');
    const mac=power('mac','Mac Studio',computer,'흰 불이 켜져 있으면 키보드나 마우스로 깨웁니다. 꺼져 있을 때만 전원을 켭니다.', '마지막 마감일 때만 종료합니다. '+macOff,{deactivate:'Mac Studio 정상 종료'});
    plan([
      begin(desk,'예약한 편집 자리를 확인합니다. 다른 사람의 편집이나 내보내기 작업이 끝날 때까지 기다립니다.'),
      screen,mac,
      [start('input','입력 장치 확인',desk,'로그인 화면 또는 바탕화면에서 키보드와 마우스가 반응하는지 봅니다.'),
       start('copy','작업 사본 열기',computer,'원본과 다른 폴더에 프로젝트와 자료를 복사합니다. 사본에서 누락된 자료가 없는지 확인합니다.')]
    ],[
      end('save','편집본 저장',computer,'프로젝트를 저장합니다. 내보내기가 끝난 뒤 결과 파일을 엽니다.',true),
      [end('image','첫 장면과 끝 장면 확인',computer,'결과 파일을 재생해 앞뒤 화면이 정상인지 확인합니다.',true),
       end('sound','결과 파일 소리 확인',desk,'결과 파일에서 소리를 확인합니다. 빠진 자료가 있으면 원본을 유지합니다.',true)],
      end('eject','외장 장치 추출',computer,'Finder에서 추출한 뒤 분리합니다. 사용 중으로 표시되면 연결을 유지하고 종료를 보류합니다.',true),
      end('logout','사용 계정 로그아웃',computer,'이번 작업에 사용한 개인 계정에서 로그아웃합니다.',true),
      mac,screen,finish(desk,'마감한 책상의 Mac과 모니터가 꺼졌는지 확인합니다.')
    ]);
  }

  function solo(key) {
    const {power,auto,start,end,begin,finish,plan}=room(key);
    const desk='m45-desk', rack='m45-rack', pc=rack+'/midi45-eds-rack-pc-visible', stage='m45-stage';
    const main=power('rack','DSP-88S',rack+'/midi45-dsp','랙에서 POWER를 ON으로 전환합니다. 나머지 장비는 개별 전원을 바꾸지 않습니다.',dspOff,dsp);
    const linked='개별 전원은 유지합니다. 이 연습에서는 파워랙 공급 상태를 표시합니다.';
    auto('ptz','PTZ 카메라',desk+'/midi45-desk-ptz-camera','rack',linked);
    auto('controller','Canon RC-IP100',desk+'/midi45-desk-rc-ip100','rack',linked);
    auto('audio','Steinberg UR22C',desk+'/steinberg-ur22c','rack',linked);
    auto('switcher','ATEM',rack+'/midi45-atem','rack',linked);
    auto('light','LUXPAD K63H',stage+'/plthink-luxpad-k63h','rack',linked);
    const system=power('pc','랙 하단 PC',pc,'랙 점등이 끝난 뒤 본체 중앙 전원 버튼을 누릅니다. Windows 화면을 확인합니다.',windowsOff,{trigger:'pc-center-power-switch',deactivate:'PC 정상 종료'});
    plan([
      begin(rack,'예약한 공간과 사용 상태를 확인합니다. 녹화·송출 중이면 전원을 유지합니다.'),
      main,start('ready','순차 점등 완료 확인',rack+'/midi45-dsp',dspReady,true),system,
      [start('camera','PTZ 구도 확인',desk+'/midi45-desk-rc-ip100','승인 장면에서 지정 카메라를 확인합니다. PTZ 조작기로 구도를 잡고 OBS 프로그램과 대조합니다.'),
       start('mic','마이크 입력 확인',desk+'/steinberg-ur22c','배정된 마이크에 말합니다. 인터페이스 입력과 OBS 음량 막대를 확인합니다.'),
       start('light','조명 조정',stage+'/plthink-luxpad-k63h','필요할 때 왼쪽 다이얼로 밝기, 오른쪽 다이얼로 색온도를 조절합니다.'),
       start('scene','배경과 필터 확인',stage+'/m45-chromakey-screen-visible','일반 촬영은 승인 일반 장면을 선택합니다. 합성은 원단과 같은 색의 카메라 필터 하나만 켭니다.')],
      start('test','OBS 시험 녹화',pc,obsTest)
    ],[
      end('stop','녹화·송출 중지',pc,endSession,true),
      [end('save','결과 파일 재생',pc,'녹화본을 복사하고 사본의 첫 장면과 끝 장면, 말소리를 확인합니다.',true),
       end('screen','배경과 조명 정리','m45-wall/phoism-background-control','사용한 원단을 지정 위치로 돌려놓고 정지 상태를 확인합니다. 조명 전원은 유지합니다.',true)],
      system,end('ptz-wait','PTZ 상태 확인',desk+'/midi45-desk-ptz-camera','STATUS가 깜박이고 있으면 멈출 때까지 랙 전원을 유지합니다.',true),
      main,finish(rack,'랙과 본체의 종료 상태를 확인합니다. 다른 장비의 개별 스위치는 그대로 둡니다.')
    ]);
  }
  solo('M4');
  solo('M5');

  {
    const {power,start,end,begin,finish,plan}=room('LED');
    const audio='led-audio', cart='led-cart', pc=cart+'/led-operation-pc', consolePath=cart+'/led-signage-console', screen='led-wall/housing';
    const gear=[
      ...['왼쪽','오른쪽'].map((side,i)=>power(i?'right':'left',side+' 스피커',audio+'/jbl-eon710',
        side+' 스피커의 전원을 따로 확인합니다. JBL EON710 모델에서만 POWER를 짧게 눌러 녹색 표시를 확인합니다.',
        side+' 스피커를 끕니다. EON710은 POWER를 누르고 화면이 꺼져 빨간 표시가 유지되면 손을 뗍니다.')),
      power('audio','음향 콘솔','led-desk','사용할 음향 콘솔을 켭니다. 입력과 출력 음량을 낮게 유지합니다.','소리가 멎었는지 확인하고 음향 콘솔을 끕니다.'),
      power('pc','운영 PC',pc,'이동대의 PC 본체를 켜고 Windows 화면을 확인합니다.',windowsOff,{trigger:'m60-power-button',deactivate:'운영 PC 정상 종료'}),
      power('signage','LED 콘솔',consolePath,'사이니지 콘솔을 켜고 지정 입력을 확인합니다.','사이니지 콘솔의 전원을 끄고 상태를 확인합니다.')
    ];
    plan([
      begin(cart,'다른 상영이 진행 중이면 전원과 설정을 유지합니다. 음량을 낮추고 시동합니다.'),
      gear,start('source','상영 디스크 읽기',cart+'/external-optical-drive','디스크를 넣은 뒤 MakeMKV에서 해당 드라이브를 열고 제목 목록을 확인합니다.'),
      start('play','시험 영상 재생',pc,'디스크는 VLC에서 Ctrl+D → DVD 또는 블루레이 → 디스크 메뉴 없음 → 인식된 드라이브(예시 D:)를 선택해 재생합니다.'),
      [start('image','LED 화면 확인',screen,'지정 영상이 화면에 잘리지 않고 나오는지 확인합니다.'),
       start('sound','좌우 시험음 확인',audio,'시험음을 낮은 음량으로 재생하고 양쪽 스피커 소리를 각각 확인합니다.')]
    ],[
      end('stop','상영 종료',pc,'재생을 멈추고 음량을 낮춥니다.',true),
      end('disc','디스크 회수',cart+'/external-optical-drive','드라이브에서 디스크를 꺼냅니다. 외장 저장 장치를 사용했다면 안전하게 꺼냅니다.',true),
      reverse(gear),finish(screen,'화면과 PC, 두 콘솔, 좌우 스피커의 종료 상태를 확인합니다.')
    ]);
  }

  {
    const {power,auto,start,end,begin,finish,plan}=room('ACT');
    const rack='active/', desk='act-console', movement=rack+'dmc202-movement';
    const lower=power('lower','맨 아래 PSQ-100',rack+'power-sequence-lower',
      '랙 맨 아래 장치의 SEQUENCE를 조작합니다. 지정 채널의 시동을 확인합니다.',
      '위쪽 PSQ-100의 종료를 확인한 뒤 맨 아래 장치를 마지막으로 끕니다.',psq);
    const upper=power('upper','바로 위 PSQ-100',rack+'power-sequence-upper',
      '하단 시동이 끝났으면 바로 위 장치의 SEQUENCE를 조작합니다.',
      '위쪽 개별 전원이 모두 정리됐는지 확인한 뒤 위쪽 PSQ-100을 끕니다.',psq);
    const linked='두 PSQ-100을 켠 뒤 양쪽 표시창과 콘솔 화면을 확인합니다. 화면이 켜지지 않으면 시동 확인을 보류합니다.';
    auto('wing','Behringer WING',desk+'/behringer-wing','upper',linked);
    auto('ls1','LightShark LS1',desk+'/lightshark-ls1','upper',linked);
    const pg=power('conditioner','PG-2 Type F',rack+'power-conditioner',
      '지정된 POWER 상태와 계기 표시를 확인합니다. 경고가 보이면 진행을 멈춥니다.',
      '이번에 켠 POWER만 끕니다. 전면 상시 전원과 차단기는 조작하지 않습니다.',{control:'power-rocker'});
    const splitters=[5,4,3,2,1].map((n,i)=>power('dmx-'+n,'DMX512 분배기 '+(i+1)+'번째',rack+'branch-power-0'+n,
      '아래에서 '+(i+1)+'번째입니다. 지정된 분배기라면 아래쪽 ON과 붉은 표시를 확인합니다.',
      '아래에서 '+(i+1)+'번째입니다. 사용한 분배기만 위쪽 OFF로 돌립니다.',{control:'splitter-power-rocker'}));
    const rd=power('rd','R/D 지정 회로',rack+'shelf-lighting-power',
      '사용 구역과 로커 번호가 확인된 회로만 I를 누릅니다. 바로 위 빨간 표시등을 확인합니다.',
      '이번에 켠 구역의 로커만 O를 누르고 표시등이 꺼졌는지 확인합니다.');
    const cd=power('cd','VOLT VCD-M6000',rack+'volt-cd-player','왼쪽 POWER를 켜고 LCD의 현재 소스와 조그 점등을 확인합니다.','재생을 멈추고 디스크를 회수한 뒤 전원을 끕니다.',{control:'power-button'});
    const wireless=power('receiver','DWR-102',rack+'dwr102-top','POWER의 녹색 링과 두 LCD를 확인합니다. 사용할 마이크와 지정 채널을 대조합니다.','사용한 마이크와 수신기 전원을 끕니다.',{control:'power-button'});
    const pc=power('pc','운영 PC',desk,'파워랙과 별도로 사용할 PC를 켭니다. 바탕화면이 보이는지 확인합니다.',windowsOff,{deactivate:'운영 PC 정상 종료'});
    plan([
      begin('active','이번 작업에 필요한 장비를 확인합니다. 다른 공연이 진행 중이거나 두 장치 중 하나만 켜진 이유를 모르면 시동을 보류합니다.'),
      lower,upper,start('ready','두 표시창과 콘솔 확인','active','양쪽 LCD의 지정 채널과 WING·LightShark LS1 화면을 각각 확인합니다.',true),
      pg,start('s32','S32 전원과 신호 확인',rack+'s32-stage-box','S32 전원 표시와 연결 상태를 확인합니다. 앞쪽에 꽂힌 케이블은 그대로 둡니다.'),
      ...splitters,rd,start('dmc','DMC-202 앞판 확인',movement,'상영을 준비할 때 앞판 표시와 두 MOVEMENT 번호를 대조합니다.'),cd,wireless,pc,
      [start('sound','객석 음향 시험',desk+'/behringer-wing','지정 마이크에 말합니다. WING 입력과 MAIN 미터, 객석 소리를 확인합니다.'),
       start('light','조명 장면 확인',desk+'/lightshark-ls1','지정 페이지와 재생 번호를 대조하고 해당 구역의 위치와 밝기를 확인합니다.'),
       start('screen','상영 장치 확인',movement,'가상 장면에서 영상을 선택하고 화면과 소리를 확인합니다.')]
    ],[
      end('stop','공연·상영 마치기',desk,'재생과 녹화를 멈추고 음량을 낮춥니다.',true),
      [end('save','기록 사본 확인',desk,'녹화했다면 파일 사본이 열리는지 확인합니다.',true),
       end('return','대여품 반납 확인',desk,'마이크와 악기, 앰프, 케이블을 정리하고 대여품 수량을 대조합니다.',true)],
      end('projector','프로젝터 종료 확인',movement,'상영했다면 프로젝터를 정상 종료합니다. 냉각 중에는 랙 전원을 유지합니다.',true),
      end('cool','냉각 완료 확인',movement,'프로젝터를 사용했다면 냉각이 끝났는지 확인합니다. 끝나기 전에는 수납하지 않습니다.',true),
      end('store','승강 장치 수납 확인',movement,'사용했다면 스크린과 프로젝터를 수납하고 양쪽이 완전히 올라가 멈췄는지 확인합니다.',true),
      pc,wireless,cd,rd,...reverse(splitters),pg,upper,lower,
      finish('active','두 PSQ-100의 상태를 각각 확인합니다. 켜 둔 기기와 점검할 항목을 기록합니다.')
    ]);
  }

  function activity(key,id,label,path,detail) {
    rooms[key].devices[id]={id,label,route:key+'/'+path,detail,manual:true,kind:'status',activity:true,bindings:[]};
  }
  const obsDetail='저장 위치와 시험 녹화본을 확인한 뒤 본 촬영을 시작합니다.';
  activity('M1','record','OBS 녹화','m1-desk-verified',obsDetail);
  activity('M1','local','캠코더 자체 기록','m1-stage-verified/panasonic-ag-cx10','카드와 기록 표시를 확인합니다. 자체 기록과 OBS 녹화를 각각 관리합니다.');
  activity('M2','sound','Logic Pro 녹음','m2-desk/apple-mac-studio','입력을 확인한 트랙에서 R을 켠 뒤 녹음을 시작합니다. R은 녹음 대기입니다.');
  activity('M2','record','OBS 녹화','m2-desk/midi2-atem','영상이 필요하면 Logic Pro와 함께 사용합니다. PTZ 구도와 ATEM 출력을 먼저 확인합니다.');
  activity('M3','edit','프로젝트 편집','m3-desk/midi3-mac-studio','작업 사본에서 편집합니다. 종료 전 저장하고 결과 파일을 재생합니다.');
  for (const key of ['M4','M5']) activity(key,'record','OBS 녹화','m45-rack/midi45-eds-rack-pc-visible',obsDetail);
  activity('LED','playback','영상 상영','led-wall/housing','지정 영상의 화면과 좌우 소리를 확인하고 상영을 시작합니다.');
  activity('ACT','performance','공연·리허설','act-console/behringer-wing','사용할 음향과 조명 장면을 확인한 뒤 진행합니다.');

  for (const [key,ids] of Object.entries({
    M1:['speaker','remote'],
    M2:['api','dm3','speaker','obs'],
    M4:['light'], M5:['light'],
    ACT:['conditioner','dmx-5','dmx-4','dmx-3','dmx-2','dmx-1','rd','dmc','cd','receiver','pc','sound','light','screen']
  })) {
    for (const id of ids) rooms[key].steps.open[id].optional=true;
  }

  const fileSteps={
    source:{label:'상영 파일 열기',detail:'운영 PC에서 지정된 폴더를 열고 파일명과 상영 순서를 확인한 뒤 파일을 엽니다.'},
    play:{label:'파일 시험 재생',detail:'운영 PC에서 영상을 재생합니다. 시작 장면과 소리가 맞는지 확인합니다.'},
    disc:{label:'파일 재생 창 정리',detail:'재생 창을 닫고 원본이 지정 경로에 있는지 확인합니다. 외장 저장 장치를 사용했다면 안전하게 꺼냅니다.'}
  };
  function create(options={}) {
    const states = Object.create(null), histories = Object.create(null);
    const prefix = 'studio3d.studio.operations.v1.';
    let store=null;
    try { store = Object.hasOwn(options,'storage') ? options.storage : root.localStorage; } catch (_) {}
    function initial(key) {
      const r=rooms[key];
      const power=Object.fromEntries(Object.values(r.devices).filter(d=>d.manual).map(d=>[d.id,false]));
      return {mode:'open',power,checks:{},skipped:{},order:copy(r.order),...(key==='LED'?{media:'disc'}:{})};
    }
    function validOrder(key,mode,order) {
      const r=rooms[key];
      if (!Array.isArray(order) || order.length!==r.order[mode].length || new Set(order).size!==order.length) return false;
      return order.every((id,i)=>typeof id==='string' && Object.hasOwn(r.steps[mode],id) &&
        r.steps[mode][id].group===r.steps[mode][r.order[mode][i]].group);
    }
    function activeJobs(key,s) {
      return Object.values(rooms[key].devices).filter(d=>d.activity && s.power[d.id]);
    }
    function load(key) {
      const blank=initial(key);
      if (!store) return blank;
      let raw;
      try { raw=store.getItem(prefix+key); } catch (_) { store=null; return blank; }
      if (!raw) return blank;
      try {
        const o=JSON.parse(raw);
        if (!modes.includes(o.mode) || !modes.every(mode=>validOrder(key,mode,o.order[mode]))) return blank;
        const keys=Object.keys(blank.power), steps=rooms[key].steps[o.mode];
        if (!keys.every(id=>typeof o.power[id]==='boolean') || Object.keys(o.power).length!==keys.length) return blank;
        if (![o.checks,o.skipped].every(map=>map && typeof map==='object' && !Array.isArray(map) &&
          Object.keys(map).every(id=>Object.hasOwn(steps,id) && map[id]===true))) return blank;
        if (Object.keys(o.checks).some(id=>steps[id].deviceId) ||
            Object.keys(o.skipped).some(id=>!steps[id].optional || o.power[id])) return blank;


        const conflictingVideo=key==='M2' && o.mode==='open' && o.power.record && (!o.checks.obs || o.skipped.obs);
        if (conflictingVideo || (o.mode==='close' && activeJobs(key,o).length && Object.keys(o.checks).length)) {
          o.mode='close'; o.checks={}; o.skipped={};
        }
        return {mode:o.mode, power:o.power, checks:o.checks,skipped:o.skipped,order:{open:o.order.open,close:o.order.close},
          ...(key==='LED' ? {media:o.media==='file'?'file':'disc'} : {}),
          ...(key==='ACT' && o.mode==='close' ? {consoleReady:o.consoleReady===true} : {})};
      } catch (_) { return blank; }
    }
    function persist(key) {
      if (!store) return;
      try { store.setItem(prefix+key,JSON.stringify(states[key])); } catch (_) { store=null; }
    }
    for (const key of Object.keys(rooms)) {
      histories[key]=[];
      states[key]=load(key);
    }
    function state(key) {
      if (!states[key]) throw new RangeError('스튜디오를 찾을 수 없습니다.');
      return states[key];
    }
    function plan(key,mode=state(key).mode) {
      const s=state(key);
      if (!modes.includes(mode)) throw new RangeError('오픈 또는 마감을 선택하세요.');
      const steps=rooms[key].steps[mode], ids=s.order[mode];
      return ids.map((id,i)=>{
        const step=steps[id], skipped=s.mode===mode && !!s.skipped[id];
        const done=skipped || (step.deviceId ? s.power[step.deviceId]===step.value : s.mode===mode && !!s.checks[id]);
        const chosen=key==='LED' && s.media==='file' && fileSteps[id];
        const display=chosen ? {...step,...chosen,route:rooms.LED.devices.pc.route} : step;
        return {...display,...(key==='LED'?{media:s.media}:{}),done,skipped,canUp:step.group===steps[ids[i-1]]?.group,canDown:step.group===steps[ids[i+1]]?.group};
      });
    }
    function view(key) {
      const s=state(key), steps=plan(key), next=steps.find(step=>!step.done)||null;
      const phase=next ? s.mode : s.mode==='open' ? 'use' : 'closed';
      const devices=Object.values(rooms[key].devices).map(d=>{
        if (key==='ACT' && (d.id==='wing' || d.id==='ls1')) {

          const supplied=s.power.lower && s.power.upper;
          const checked=s.mode==='open' ? s.checks.ready===true : s.consoleReady===true;
          return {...copy(d),supplied,pending:supplied && !checked,on:supplied && checked};
        }
        return {...copy(d),on:s.power[d.source||d.id]};
      });
      return {room:key,mode:s.mode,phase,steps,next,devices,...(key==='LED'?{media:s.media}:{}),completed:steps.filter(t=>t.done).length,
        canUndo:histories[key].length>0,persistent:!!store,
        customOrder:modes.some(m=>s.order[m].some((id,i)=>id!==rooms[key].order[m][i]))};
    }
    function result(key,ok=true,message='') { return {ok,message,view:view(key)}; }
    function change(key,next) {
      const last=state(key);
      if (JSON.stringify(last)!==JSON.stringify(next)) {
        const chain=histories[key];
        chain.push(last);
        if (chain.length>100) chain.shift();
        states[key]=next;
        persist(key);
      }
      return result(key);
    }
    function media(key,value) {
      const s=state(key);
      if (key!=='LED' || !['disc','file'].includes(value)) return result(key,false,'시설 B에서 파일 또는 디스크를 선택하세요.');
      if (s.mode!=='open') return result(key,false,'매체는 오픈에서만 변경할 수 있습니다.');
      if (value===s.media) return result(key);
      if (s.power.playback) return result(key,false,'상영을 먼저 중지하세요.');
      const out=copy(s);
      out.media=value;
      for (const id of ['source','play','image','sound']) delete out.checks[id];
      return change(key,out);
    }
    function start(key,mode,{practice=false}={}) {
      const s=state(key);
      if (!modes.includes(mode)) return result(key,false,'오픈 또는 마감을 선택하세요.');
      if (!practice && mode===s.mode) return result(key);
      const live=activeJobs(key,s);
      if (live.length && (mode==='open' || practice)) return result(key,false,'진행 중인 '+live.map(d=>d.label).join(' · ')+' 작업을 먼저 중지하세요.');
      if (key==='LED' && s.mode==='close' && mode==='open' && !s.checks.disc && Object.values(s.power).some(Boolean)) {
        return result(key,false,'마감에서 상영 종료와 '+(s.media==='file'?'파일 재생 창 정리':'디스크 회수')+'를 먼저 확인하세요.');
      }
      const power=copy(s.power);
      if (practice) for (const id of Object.keys(power)) power[id]=mode==='close' && !rooms[key].devices[id].activity;
      const out={mode,power,checks:{},skipped:{},order:s.order};
      if (key==='LED') out.media=s.media;
      if (key==='ACT' && mode==='close') out.consoleReady=practice || s.checks.ready===true;
      return change(key,out);
    }
    function toggle(key,id,on) {
      const s=state(key), r=rooms[key], d=r.devices[id];
      if (!Object.hasOwn(r.devices,id)) return result(key,false,'해당 장비를 찾을 수 없습니다.');
      if (!d.manual) return result(key,false,key==='ACT' ? '두 PSQ-100과 연동됩니다. 표시창과 콘솔 화면을 먼저 확인하세요.' : r.devices[d.source].label+'에 연동된 상태입니다.');
      const value=on===undefined ? !s.power[id] : on;
      if (typeof value!=='boolean') return result(key,false,'켜기 또는 끄기를 선택하세요.');
      if (s.power[id]===value) return result(key);
      const active=Object.values(r.devices).find(item=>item.activity && s.power[item.id]);
      if (d.activity) {
        if (value && view(key).phase!=='use') return result(key,false,'오픈 절차를 마친 뒤 시작하세요.');
        if (value && key==='M2' && id==='record' && s.skipped.obs) return result(key,false,'영상 촬영을 미사용으로 선택했습니다. 오픈에서 영상 시험을 먼저 진행하세요.');
        return change(key,{...s,power:{...s.power,[id]:value}});
      }
      if (value && s.mode==='close') {
        if (view(key).phase!=='closed') return result(key,false,'마감 중입니다. 오픈으로 전환한 뒤 장비를 켜세요.');

        const blank=initial(key);
        const first=r.steps.open[id];
        if (plan(key,'open').some(t=>t.group<first.group && (t.guard || (t.deviceId && !t.optional)))) {
          return result(key,false,'오픈 순서에서 앞선 장비의 전원을 먼저 확인하세요.');
        }
        blank.order=s.order;
        if (key==='LED') blank.media=s.media;
        blank.power[id]=true;
        return change(key,blank);
      }
      if (!value && active) return result(key,false,'먼저 ‘'+active.label+'’ 작업을 중지하세요.');
      const direction=value?'open':'close', target=r.steps[direction][id];


      const required=plan(key,direction).find(t=>{
        if (t.group>=target.group || t.done) return false;
        if (!t.deviceId) return t.guard && s.mode===direction;
        return !t.optional || !value;
      });
      if (required) return result(key,false,'먼저 ‘'+required.label+'’ 단계를 마쳐 주세요.');
      const out=copy(s);
      out.power[id]=value;
      delete out.skipped[id];
      if (s.mode!==direction) {

        const current=r.steps[s.mode][id];
        for (const c of Object.keys(out.checks)) if (r.steps[s.mode][c].group>current.group) delete out.checks[c];
      }
      return change(key,out);
    }
    function step(key,id) {
      const {next}=view(key);
      if (!next) return result(key,false,'이 과정은 모두 마쳤습니다.');
      if (id!==undefined && next.id!==id) return result(key,false,'먼저 ‘'+next.label+'’ 단계를 마쳐 주세요.');
      if (next.deviceId) return toggle(key,next.deviceId,next.value);
      const out=copy(state(key));
      if (out.mode==='close') {
        const live=activeJobs(key,out);
        if (live.length) return result(key,false,'진행 중인 '+live.map(d=>d.label).join(' · ')+' 작업을 각각 중지하세요.');
      }
      out.checks[next.id]=true;
      return change(key,out);
    }
    function skip(key,id) {
      const {next}=view(key);
      if (!next?.optional || (id!==undefined && next.id!==id)) return result(key,false,'현재 단계는 생략할 수 없습니다.');
      const out=copy(state(key));
      if (key==='M2' && next.id==='obs' && out.power.record) return result(key,false,'OBS 녹화를 먼저 중지하세요.');
      out.skipped[next.id]=true;
      return change(key,out);
    }
    function move(key,mode,id,offset) {
      const out=copy(state(key));
      if (!modes.includes(mode) || ![-1,1].includes(offset)) return result(key,false,'한 단계씩 이동하세요.');
      const order=out.order[mode], index=order.indexOf(id), to=index+offset;
      if (index<0 || to<0 || to>=order.length) return result(key,false,'이 위치로 옮길 수 없습니다.');
      const other=order[to];
      [order[index],order[to]]=[other,id];
      if (!validOrder(key,mode,order)) return result(key,false,'선행 단계가 정해져 있습니다.');

      if (mode==='open') {
        const closing=out.order.close, i=closing.indexOf(id), j=closing.indexOf(other);
        const r=rooms[key], group=r.steps.close[id]?.group;
        const indices=closing.map((t,k)=>r.steps.close[t].group===group?k:-1).filter(k=>k>=0);
        const peers=indices.map(k=>closing[k]);
        const previous=reverse(state(key).order.open.filter(t=>peers.includes(t)));
        if (i>=0 && j>=0 && j===i-offset && previous.length===peers.length && peers.every((v,k)=>v===previous[k])) {
          [closing[i],closing[j]]=[other,id];
          if (!validOrder(key,'close',closing)) [closing[i],closing[j]]=[id,other];
        }
      }
      return change(key,out);
    }
    function undo(key) {
      state(key);
      const prev=histories[key].pop();
      if (!prev) return result(key,false,'되돌릴 작업이 없습니다.');
      states[key]=prev;
      persist(key);
      return result(key);
    }
    function reset(key) {
      return change(key,{...initial(key),order:state(key).order,...(key==='LED'?{media:state(key).media}:{})});
    }
    function restoreOrder(key) {
      return change(key,{...state(key),order:copy(rooms[key].order)});
    }

    function rehearsal(){
      const values=new Map(Object.keys(rooms).map(key=>[prefix+key,JSON.stringify(states[key])]));
      return create({storage:{getItem:key=>values.get(key),setItem:(key,data)=>values.set(key,data)}})
    }
    return {view,plan,media,start,step,skip,toggle,move,undo,reset,restoreOrder,rehearsal};
  }
  root.StudioOperations=Object.freeze({create,rooms:Object.freeze(Object.keys(rooms))});
})(typeof window==='object' ? window : globalThis);


;

window.StudioDimensions = {
  "yamaha-dm3": {
    "w": 320,
    "h": 140,
    "d": 455,
    "source": "https://europe.yamaha.com/en/business/audio/products/mixers/dm3/specs.html",
    "note": "DM3와 DM3 Standard의 외형 치수가 같다."
  },
  "ssl-uf8": {
    "w": 431,
    "h": 62.7,
    "d": 266,
    "source": "https://www.solidstatelogic.com/products/uf8?tab=overview",
    "note": "제조사 폭·깊이·높이 순서를 변환했다. 받침 각도는 반영하지 않았다."
  },
  "canon-rc-ip100": {
    "w": 350,
    "h": 110,
    "d": 182,
    "source": "https://www.usa.canon.com/shop/p/rc-ip100",
    "note": "컨트롤러 전체 외형 기준. 조이스틱도 모형 높이에 포함했다."
  },
  "apple-mac-studio": {
    "w": 197,
    "h": 95,
    "d": 197,
    "source": "https://images.apple.com/uk/mac-studio/specs/",
    "note": "기술 사양의 cm 값을 환산했다. "
  },
  "steinberg-ur22c": {
    "w": 159,
    "h": 47,
    "d": 159,
    "source": "https://www.steinberg.net/audio-interfaces/ur22c/",
    "note": "본체의 폭과 깊이가 같다. 연결 케이블은 제외했다."
  },
  "qsenn-k1000": {
    "w": 450,
    "h": 30,
    "d": 140,
    "source": "https://qsenn.co.kr/product/detail.html?product_no=108",
    "note": "공식 상세 이미지 하단의 106키 사양. 키캡 높이를 포함했다."
  },
  "qsenn-m1000": {
    "w": 61,
    "h": 34,
    "d": 104,
    "source": "https://qsenn.co.kr/product/detail.html?product_no=107",
    "note": "공식 상세 이미지의 104(W) × 61(D) × 34(H)를 사용 자세로 돌려 긴 변을 앞뒤로 두었다."
  },
  "behringer-wing": {
    "w": 870,
    "h": 201,
    "d": 575,
    "source": "https://www.behringer.com/en/wing/wing-black",
    "note": "제조사 WING 본체 기준. Compact와 Rack 제외."
  },
  "lightshark-ls1": {
    "w": 430,
    "h": 100,
    "d": 330,
    "source": "https://media.equipson.es/Docs/catalogos/LightShark_Brochure_2019_web_20190410114359.pdf#page=4",
    "note": "제조사 카탈로그의 폭·높이·깊이 표기 기준."
  },
  "blackmagic-atem-1me-constellation-4k": {
    "w": 280.5,
    "h": 44.2,
    "d": 226.4,
    "source": "https://www.blackmagicdesign.com/kr/products/atemconstellation/techspecs/W-APS-40",
    "note": "제조사 외형도를 참고한 모형입니다."
  },
  "blackmagic-ultrastudio-4k-mini": {
    "w": 210,
    "h": 46.1,
    "d": 177,
    "source": "https://www.blackmagicdesign.com/kr/products/ultrastudio/techspecs/W-DLUS-11",
    "note": "제조사 외형도 기준. 앞 노브와 후면 단자를 포함한다."
  },
  "jbl-305p-mkii": {
    "w": 185,
    "h": 298,
    "d": 231,
    "source": "https://jblpro.com/en/products/305p-mkii.html",
    "note": "캐비닛 높이·폭·깊이 순서를 변환했다."
  },
  "neumann-kh-120-ii": {
    "w": 182,
    "h": 287,
    "d": 227,
    "source": "https://www.neumann.com/en-gb/products/monitors/kh-120-ii",
    "note": "캐비닛 높이·폭·깊이 순서를 변환했다."
  },
  "jbl-eon710": {
    "w": 332,
    "h": 587,
    "d": 305,
    "source": "https://jblpro.com/en-US/products/jbl-eon710.html",
    "note": "제품 외형 기준. 봉과 삼각대는 제외했다."
  },
  "canon-cr-n100": {
    "w": 154,
    "h": 178,
    "d": 164,
    "source": "https://www.usa.canon.com/support/p/cr-n100",
    "note": "제조사 근삿값. 선반 및 카메라의 회전 여유 공간은 제외했다."
  },
  "lg-27up650k-w": {
    "w": 613.5,
    "h": 459.3,
    "d": 239.3,
    "source": "https://www.lg.com/uk/monitors/uhd-4k-5k/27up650k-w/",
    "note": "기본 스탠드 기준. 높이 459.3~569.3 mm. "
  },
  "akg-c414-xls": {
    "w": 50,
    "h": 160,
    "d": 38,
    "source": "https://www.akg.com/C414XLS-B.html",
    "note": "마이크 단품 기준. 마운트와 스탠드는 제외했다."
  },
  "panasonic-ag-cx10": {
    "w": 129,
    "h": 159,
    "d": 257,
    "source": "https://help.na.panasonic.com/answers/features-and-specifications-camcorder-model-ag-cx10/",
    "note": "제조사 근삿값. 핸들·렌즈 후드·아이컵 포함, 돌출부 제외."
  },
  "sennheiser-ew-d-em": {
    "w": 212,
    "h": 44,
    "d": 189,
    "source": "https://docs.cloud.sennheiser.com/en-us/ew-d/specifications-ew-d-em.html",
    "note": "수신기 한 대 기준. 랙 브래킷과 안테나는 별도다."
  },
  "aputure-lantern-90": {
    "w": 900,
    "h": 700,
    "d": 900,
    "source": "https://help.aputure.com/en/modifiers/lantern-90",
    "note": "펼쳐서 아래로 향한 상태의 지름 900 mm, 높이 700 mm. 광원과 거치대는 제외했다."
  }
};

window.StudioScalePlan = {"M1/m1-desk-verified/yamaha-dm3":{"x":-1.42,"y":0.86885714,"z":-2.47,"w":0.44799999,"h":0.17771429,"d":0.63700003},"M1/m1-desk-verified/qsenn-k1000":{"x":-2.252,"y":0.79638,"z":-2.85,"w":0.63000003,"h":0.03276,"d":0.196},"M1/m1-desk-verified/qsenn-m1000":{"x":-1.832,"y":0.8038,"z":-2.85,"w":0.0854,"h":0.0476,"d":0.14560001},"ACT/act-console/behringer-wing":{"x":-0.46,"y":0.94464967,"z":-3.595,"w":1.43549994,"h":0.27729933,"d":0.94875003},"ACT/act-console/lightshark-ls1":{"x":-1.782,"y":0.8681235,"z":-3.68,"w":0.70949999,"h":0.12424699,"d":0.54449998},"M2/m2-desk/midi2-dm3":{"x":-0.83,"y":0.86840031,"z":1.256,"w":0.44799999,"h":0.17680063,"d":0.637},"M2/m2-desk/midi2-atem":{"x":-0.285,"y":0.81094,"z":1.106,"w":0.3927,"h":0.06187999,"d":0.29674009},"M2/m2-desk/midi2-uf8":{"x":0.318,"y":0.81351451,"z":1.048,"w":0.60340002,"h":0.06702902,"d":0.37239999},"M2/m2-desk/apple-mac-studio":{"x":1.589,"y":0.8465,"z":1.147,"w":0.27579999,"h":0.133,"d":0.27415507},"M2/m2-desk/canon-rc-ip100":{"x":2.395,"y":1.16419635,"z":1.137,"w":0.49000001,"h":0.10039269,"d":0.25479999},"M3/m3-desk/midi3-mac-studio":{"x":-0.892,"y":0.8315,"z":0.32,"w":0.27579999,"h":0.133,"d":0.27415506},"M4/m45-desk/midi45-desk-rc-ip100":{"x":-0.095,"y":0.82378492,"z":-1.388,"w":0.49000002,"h":0.10356984,"d":0.2548},"M4/m45-desk/steinberg-ur22c":{"x":-0.446,"y":0.86389999,"z":0.075,"w":0.2226,"h":0.06579999,"d":0.19719211},"M5/m45-desk/midi45-desk-rc-ip100":{"x":-1.375,"y":0.82378492,"z":-0.588,"w":0.49000002,"h":0.10356984,"d":0.2548},"M5/m45-desk/steinberg-ur22c":{"x":-1.726,"y":0.86389999,"z":0.875,"w":0.2226,"h":0.06579999,"d":0.19719211}};

(() => {
  const byRoute = {"M1/m1-desk-verified/yamaha-dm3":[1.1298375706,1.0,0.9567764904],"M1/m1-desk-verified/qsenn-k1000":[0.9304257085,1.0,1.0441945192],"ACT/act-console/behringer-wing":[0.995527414,1.0,1.0],"ACT/act-console/lightshark-ls1":[1.0,1.0,0.817859464],"M2/m2-desk/midi2-dm3":[1.0287530414,1.0,0.9567765354],"M2/m2-desk/midi2-atem":[0.9973147602,1.1086474501,1.0],"M2/m2-desk/midi2-uf8":[0.9850972102,1.0,1.0],"M2/m2-desk/canon-rc-ip100":[0.9690908513,1.0,1.0],"M4/m45-desk/midi45-desk-rc-ip100":[0.9837837436,1.0,1.0],"M4/m45-desk/steinberg-ur22c":[0.9634286912,1.0309901738,1.0],"M5/m45-desk/midi45-desk-rc-ip100":[0.9837837436,1.0,1.0],"M5/m45-desk/steinberg-ur22c":[0.9634286912,1.0309901738,1.0]};
  const adjusted = new WeakSet();
  window.StudioFitControls = (parent, route) => {
    const factors = byRoute[route];
    if (!factors || adjusted.has(parent)) return;
    for (const child of parent.children) {
      if (!child.userData.is_relief) continue;
      child.scale.set(child.scale.x * factors[0], child.scale.y * factors[1], child.scale.z * factors[2]);
    }
    adjusted.add(parent);
  };
})();


;


(() => {
  'use strict';
  const modes = ['studio','maple','felt'];
  const smooth = (a,b,x) => {const v = Math.max(0, Math.min(1, (x-a)/(b-a))); return v*v*(3-2*v);};
  const palette = {
    oak: '#dfc5a0', ash: '#e7d1aa', slat: '#e1c7a3', cedar: '#d9b18c', white: '#edece5',
    felt: '#56606a', marine: '#485a6e', fog: '#acaea9', graphite: '#9a9fa1', slate: '#858d94',
    desk: '#515861', cloth: '#494e53'
  };


  function surface(T,name,anisotropy) {
    const c = document.createElement('canvas');
    const wood = ['oak','ash','slat','cedar'].includes(name);
    const plank = name === 'oak';
    const slots = name==='slat'||name==='cedar';
    const pile = ['fog','graphite','slate'].includes(name);
    const felt = ['marine','felt'].includes(name);
    const n = c.width = c.height = wood||pile ? 512 : 256;
    const ctx = c.getContext('2d');
    let seed=18457;
    const rng = () => ((seed = Math.imul(1664525,seed)+1013904223|0)>>>0)/4294967296;
    const noise = length => Array.from({length},()=>rng()-.5);
    const tones=noise(1024), grain=noise(1024);
    ctx.fillStyle=palette[name];ctx.fillRect(0,0,n,n);
    const data=ctx.getImageData(0,0,n,n), pixels=data.data;
    for(let y=0;y<n;y++) {
      const bend=Math.sin(2*Math.PI*y/n);
      for(let x=0;x<n;x++) {
        const k=(y*n+x)*4;
        let luminosity=(rng()-.5)*(pile?42:felt?26:wood?8:10);
        if(wood) {
          const pitch=plank?32:slots?32:128;
          const board=Math.floor(x/pitch), u=x%pitch;
          const fiber=(x+Math.round(1.5*bend+1.4*Math.sin(x*.047+5*bend))+n)%n;
          luminosity+=grain[fiber]*8+grain[x]*3 + 1.5*Math.sin(fiber*.78);
          if(plank){
            const run=(y+Math.ceil(tones[board+64]*n)+n)%n;
            const seam=run%(n/2);
            luminosity+=tones[board*2+(run<n/2?0:1)]*14;
            if(u===0||seam===0)luminosity-=31;
            else if(u===1||seam===1)luminosity+=7;
          } else if(slots) {
            luminosity+=tones[board]*10;
            if(u<3)luminosity-=103;
            else if(u===3||u===31)luminosity-=35;
            else if(u===4||u===30)luminosity+=8;
          }
        } else if(pile){
          const tile=(x>>7)*4+(y>>7), twist=((x>>7)+(y>>7))%2===0;
          const thread=twist?x:y;
          luminosity+=tones[tile]*10+grain[thread]*11+tones[(thread>>2)+100]*5;
          if(x%128===0||y%128===0) luminosity-=15;
        } else if(felt){
          luminosity+=((x+y)%2)*4+grain[x]*7+tones[y]*6;
          if(x%128<2)luminosity-=17;
          else if(x%128===2)luminosity+=7;
        } else if(name==='cloth'){
          luminosity+=3*Math.sin(x*Math.PI/2)*Math.cos(y*Math.PI/2);
        }
        for(let i=0;i<3;i++)pixels[k+i]+=luminosity;
      }
    }
    ctx.putImageData(data,0,0);
    const texture=new T.CanvasTexture(c);
    texture.name='studio / '+name;
    texture.colorSpace=T.SRGBColorSpace;
    texture.wrapS=texture.wrapT=T.RepeatWrapping||1000;
    texture.anisotropy=anisotropy;
    return texture;
  }


  function project(material,kind,span,bounds) {
    const floor=kind==='floor', ceiling=kind==='ceiling', horizontal=floor||ceiling||kind==='table';
    const mirror=kind==='mirror', glass=kind==='glass';
    const wall=kind==='wall',divider=kind==='partition';
    const area=horizontal?'position.xz':'vec2(abs(wn.z)>abs(wn.x)?wp.x:wp.z,wp.y)';
    const uv=material.map?'vMapUv = '+area+' / '+Number(span).toFixed(4)+';':'';
    const vars='\nuniform vec4 roomBounds;\nvarying vec3 roomWorld;\nvarying vec3 roomNode;\nvarying vec3 roomAxis;\n';
    const fragment = ceiling?`
      vec2 wallDistance = roomBounds.zw - abs(roomWorld.xz);
      float edge = min(wallDistance.x,wallDistance.y);
      vec2 joint = abs(fract(roomWorld.xz/1.2)-.5);
      float score = min(joint.x,joint.y);
      float aa = clamp(fwidth(score),.001,.05);
      float line = smoothstep(.001,.001+aa,score);
      float spread = smoothstep(.10,1.20,edge);
      float diff = .5 + .5*sin(roomWorld.x*2.62)*cos(roomWorld.z*2.62);
      diffuseColor.rgb *= (.68+.28*spread+.05*diff)*(.90+.10*line);`
      : floor?`
      vec2 rem = roomBounds.zw - abs(roomNode.xz);
      float edge = min(rem.x, rem.y);
      if (roomAxis.y > 0.6) {
        float shadow = exp(-max(edge,0.)*5.1);
        float stretch = .5+.25*sin(roomNode.x*1.84)+.25*cos(roomNode.z*1.73);
        diffuseColor.rgb *= .91 + .12*stretch - .34*shadow;
      } else {
        diffuseColor.rgb = mix(vec3(.115,.125,.138),vec3(.42,.43,.43),smoothstep(-.094,-.082,roomWorld.y));
      }`
      : wall||divider?`
      float level = max(roomWorld.y,0.);
      float aa = clamp(fwidth(level),.001,.035);
      float skirt = 1.-smoothstep(.102-aa,.102+aa,level);
      float lip = 1.-smoothstep(.009,.011+aa,abs(level-.108));
      vec2 dist = max(vec2(0.),roomBounds.zw-abs(roomWorld.xz)-.12);
      float along = abs(roomAxis.z)>.5 ? roomWorld.x : roomWorld.z;
      float end = abs(roomAxis.z)>.5 ? dist.x : dist.y;
      float wedge = .86+.14*smoothstep(.1,1.,end);
      float pool = smoothstep(1.2,2.9,level)*(.55+.45*cos(3.19*along));
      diffuseColor.rgb *= (.54 + .48*smoothstep(.0,2.4,level))*wedge;
      diffuseColor.rgb *= 1. - .24*smoothstep(2.93,3.30,level);
      diffuseColor.rgb += vec3(.059,.049,.037)*pool;
      diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.13,.125,.118),skirt);
      diffuseColor.rgb *= 1.-.45*lip;
      if (abs(roomAxis.y)>.64) diffuseColor.rgb=vec3(.58,.56,.52);`
      : mirror?`

      vec3 rd=reflect(normalize(roomWorld-(cameraPosition-vec3(roomBounds.x,0.,roomBounds.y))),normalize(roomAxis));
      vec3 halfRoom=vec3(roomBounds.z-.135,1.645,roomBounds.w-.135);
      vec3 origin=roomWorld-vec3(0.,1.65,0.);
      vec3 edge=(halfRoom-sign(rd)*origin)/max(abs(rd),vec3(.0001));
      float distance=min(min(edge.x,edge.y),edge.z);
      vec3 point=roomWorld+rd*distance;
      vec2 grain=vec2(edge.x<edge.z?point.z:point.x,point.y)/${Number(span).toFixed(4)};
      vec3 reflected=texture2D(map,grain).rgb * (.64+.27*smoothstep(.0,2.6,point.y));
      float skirt=1.-smoothstep(.10,.12,point.y);
      reflected=mix(reflected,vec3(.19,.17,.15),skirt);
      float glint=.02*smoothstep(.13,.99,sin(rd.z*4.3-rd.y));
      if (edge.y<min(edge.x,edge.z)) {
        reflected=rd.y>.0?vec3(.64,.63,.61):vec3(.62,.49,.34)+vec3(.014*cos(point.x*39.));
      }
      diffuseColor.rgb=mix(reflected,vec3(.72,.78,.82),.19)+glint;`
      : glass?`
      vec3 ray=normalize(cameraPosition-vec3(roomBounds.x,0.,roomBounds.y)-roomWorld);
      float glancing = 1.-abs(dot(ray,normalize(roomAxis)));
      float face = abs(roomAxis.z)>.5 ? ray.x : ray.z;
      float shine = smoothstep(.46,.50,sin((face+ray.y*.42)*5.))*.04;
      float horizon = smoothstep(-.23,.17,ray.y);
      diffuseColor.rgb = mix(vec3(.61,.729,.78),vec3(.34,.46,.51),horizon)
                + vec3(shine+glancing*.16+.055*ray.y);
      diffuseColor.a += glancing*.2;`
      : kind==='table'? `
      if (abs(roomAxis.y)<.55) diffuseColor.rgb*=.75;` : '';
    material.customProgramCacheKey=()=>['studio3d-interior-3',kind,uv].join('/');
    material.onBeforeCompile=shader=>{
      shader.uniforms.roomBounds = {value:bounds};
      shader.vertexShader=vars+shader.vertexShader.replace('#include <uv_vertex>',`
        #include <uv_vertex>
        vec3 wn=normalize(mat3(modelMatrix)*normal);
        vec3 wp=(modelMatrix*vec4(position,1.)).xyz;
        wp.xz-=roomBounds.xy;
        roomWorld=wp;roomNode=position;roomAxis=wn;
        ${uv}
      `);
      shader.fragmentShader=vars+shader.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\n'+fragment);
    };
  }

  class StudioInteriors {
    constructor(scene) {
      this.s=scene;
      this.T=window.THREE;
      this.direction=new this.T.Vector3();
      this.materials=new Map();
      this.surfaces=new Map();
      this.records=new Map();
      this.walls=[];
      this.bounds=new Map();
      this.ceilings=[];
      for(const [room,{x,z,w,d}] of Object.entries(scene.layout.rooms)){
        this.bounds.set(room,new this.T.Vector4(x,z,w/2,d/2));
        const plate=new this.T.Mesh(new this.T.PlaneGeometry(w-.09,d-.09),this.material('ceiling','white',room));
        plate.rotation.x=Math.PI/2;
        plate.name=room+' · overhead reveal';
        plate.visible=false;
        this.ceilings.push({room,plate});
        scene.scene.add(plate);
      }
      this.aniso=Math.min(4,scene.renderer?.capabilities?.getMaxAnisotropy?.()||2);
      this.contacts=scene.contacts.map(({plane,base})=>[plane,plane.position.y,plane.material.opacity,
        base.zone ? scene.meshes.filter(r=>(r.key===base.zone||r.key.startsWith(base.zone+'/'))&&
          !r.info.is_face&&!r.info.is_relief&&!r.info.overlay_only&&r.info.role!=='detail') : []]);
      const trims=new Map(scene.meshes.filter(r=>r.info.kind==='wall' && r.box.max.y-r.box.min.y<.25).map(r=>[r.info.fixture_index,r.mesh]));
      const low=scene.meshes.filter(r=>r.info.kind==='wall' && r.box.max.y-r.box.min.y>.25);
      for(const [index,{room,mesh}] of scene.eyeWalls.entries()){
        const {width,depth}=mesh.geometry.parameters;


        const cap=new this.T.Mesh(new this.T.BoxGeometry(width+.009,.045,depth+.009),this.material('trim'));
        cap.name=room+' · cut edge';cap.visible=false;
        scene.scene.add(cap);
        const axis=width>=depth?'z':'x';
        const originalKey=mesh.userData.pickKey;
        cap.userData.pickKey=mesh.userData.pickKey=room;
        this.walls.push({room,mesh,originalKey,low:low[index],trim:trims.get(low[index]?.info.fixture_index+1),cap,original:mesh.material,y:mesh.position.y,
          axis});
      }
      this.savedFloors=Array.from(scene.rooms.values(),r=>[r,r.tint.clone(),r.shadow.material.opacity]);
    }

    material(kind,name,room) {
      const key=[kind,name,room].join('.');
      if(this.materials.has(key))return this.materials.get(key);
      const T=this.T;
      const glass=kind==='glass',mirror=kind==='mirror';
      const finish={trim:0xe4dfd5,frame:0x515a5b,leg:0x43484c};
      const settings={color:finish[kind]||0xffffff};
      if(name){
        if(!this.surfaces.has(name))this.surfaces.set(name,surface(T,name,this.aniso));
        settings.map=this.surfaces.get(name);
      }
      if(glass)Object.assign(settings,{transparent:true,opacity:.19,depthWrite:false,side:T.DoubleSide});
      const material=glass||mirror?new T.MeshBasicMaterial(settings):
        new T.MeshStandardMaterial({...settings,metalness:kind==='frame'?.31:0,roughness:kind==='table'?.65:.92});
      if(!finish[kind]){
        const params={oak:2.56,slat:.96,cedar:.96,ash:.92,fog:2,graphite:2,slate:2,marine:1.6,felt:1.6,cloth:.18};
        const bounds=this.bounds.get(room)||new T.Vector4(0,0,32,32);
        project(material,kind,params[name]||.74,bounds);
      }
      material.name='studio / '+key;
      this.materials.set(key,material);
      return material;
    }

    apply(mode='studio') {
      if(!modes.includes(mode))throw new RangeError('Unknown studio finish '+mode);
      if(this.disposed||this.mode===mode)return;
      this.mode=mode;
      const s=this.s;
      const wall=id=>mode==='maple'?'cedar':mode==='felt'?'felt':id==='LED'?'marine':'slat';
      for(const r of s.meshes) {
        const {info,base,room:id}=r;
        if(info.is_face||info.is_relief||info.overlay_only)continue;
        const color=base.name?.match(/#[0-9a-f]{6}/i)?.[0]?.toLowerCase();
        let mat;
        switch(info.kind) {
          case 'floor':
            mat=this.material('floor',id==='ACT'?'oak':id==='LED'?'slate':id==='M1'?'fog':'graphite',id);
            r.tint.set(0xffffff);r.shadow.material.opacity=.7;
            break;
          case 'wall':
            mat=r.box.max.y-r.box.min.y>.25?this.material('wall',wall(id),id):this.material('trim');
            break;
          case 'partition': mat=this.material('partition',mode==='studio'?'ash':wall(id),id);break;
          case 'desk': mat=this.material('table',id==='M2'||id==='ACT'||id==='LED'?'ash':'desk');break;
          case 'chair': if(color==='#454d56'||color==='#445560')mat=this.material('chair','cloth');break;
          case 'leg': mat=this.material('leg');break;
          case 'glass': mat=this.material(color==='#596879'?'frame':'glass');break;
          case 'active-mirror-observed': if(color==='#bad4dd')mat=this.material('mirror',wall(id),id);break;
        }
        if(!mat)continue;
        if(!this.records.has(r))this.records.set(r,r.standard||r.mesh.material);
        r.mesh.material=r.standard=mat;
      }
      for(const w of this.walls)w.mesh.material=this.material('wall',wall(w.room),w.room);
      for(const [plane,y,opacity] of this.contacts) {
        plane.material.opacity=opacity*(y>.6?.85:1);
      }
      s.requestFrame();
    }

    update(){
      if(!this.mode||this.disposed)return;
      const s=this.s,[id,zone]=s.route;
      const map=!id,visible=!s.canvas.hidden;
      const dir=this.direction.set(0,0,1).applyQuaternion(s.camera.quaternion);
      const progress=s.motion?.progress??1;

      if(zone)for(const [plane,,,casters] of this.contacts) {
        if(plane.visible&&casters.some(r=>!r.mesh.visible))plane.visible=false;
      }
      const roomFocus=s.layout.rooms[id], cam=s.camera.position;

      const inset=roomFocus?Math.min(roomFocus.w/2-Math.abs(cam.x-roomFocus.x),
        roomFocus.d/2-Math.abs(cam.z-roomFocus.z)):0;
      const eyeBlend=s.eye?smooth(.48,.94,progress)*smooth(.14,.53,inset):0;
      const into=s.previousView?.[0]!==id||s.previousView?.[1]!==zone;
      const fade=into&&s.motion?smooth(.33,.97,progress):1;
      for(const {room,plate} of this.ceilings) {
        const r=s.layout.rooms[room];
        this.bounds.get(room).set(r.x,r.z,r.w/2,r.d/2);
        plate.visible=visible&&s.eye&&!zone&&room===id&&eyeBlend>.96;
        if(plate.visible)plate.position.set(r.x,3.298,r.z);
      }
      for(const {room,mesh,low,axis,cap,trim} of this.walls){
        const eye=s.eye&&room===id;
        const allowed=visible&&!zone&&!!low?.mesh.visible&&(map||room===id);
        const pos=s.layout.rooms[room];
        const back=-Math.sign(mesh.position[axis]-pos[axis])*dir[axis];
        const rear=(map?.79:1.64)*smooth(.06,.35,back);
        const h=allowed?(eye?rear+(2.64-rear)*eyeBlend:rear*fade):0;
        cap.visible=mesh.visible=h>.045;
        if(!mesh.visible)continue;
        if(trim)trim.visible=false;


        low.mesh.visible=false;
        mesh.scale.y=(h+.66)/2.64;
        mesh.position.y=(h+.66)/2;
        if(map&&s.picks&&!s.picks.includes(mesh))s.picks.push(mesh,cap);
        cap.position.copy(mesh.position);
        cap.position.y=.66+h+.022;
      }
      for(const [r] of this.savedFloors) {
        r.standard.color.set(map&&s.hover===r.room?0xffedce:0xffffff);
        if(r.edge.visible) {
          r.edge.visible=map&&s.hover===r.room;
          for(const beam of r.edge.children)beam.material.color.set(0x4c7abb);
        }
      }
    }

    dispose(){
      if(this.disposed)return;
      this.disposed=true;
      for(const {plate} of this.ceilings){this.s.scene.remove(plate);plate.geometry.dispose();}
      for(const {mesh,cap,original,y,originalKey} of this.walls){
        if(originalKey===undefined)delete mesh.userData.pickKey;
        else mesh.userData.pickKey=originalKey;
        mesh.material=original;
        mesh.position.y=y;mesh.scale.set(1,1,1);
        this.s.scene.remove(cap);cap.geometry.dispose();
      }
      for(const [plane,y,opacity] of this.contacts){plane.position.y=y;plane.material.opacity=opacity;}
      for(const [r,original] of this.records)r.mesh.material=r.standard=original;
      for(const [r,tint,opacity] of this.savedFloors){r.tint.copy(tint);r.shadow.material.opacity=opacity;}
      for(const mat of this.materials.values()){
        this.s.dims?.get(mat)?.dispose();
        this.s.dims?.delete(mat);
        mat.dispose();
      }
      for(const tex of this.surfaces.values())tex.dispose();
      this.materials.clear();this.surfaces.clear();this.records.clear();
      this.s.requestFrame();
    }
  }
  window.StudioInteriors=StudioInteriors;
})();


;

"use strict";

window.TourScene=class TourScene extends window.StudioScene {
  install(root){
    this.calibrated=[];
    root.traverse(o=>{
      const route=o.userData.route, p=window.StudioScalePlan?.[route], old=this.layout.items[route];
      if(!old || !p || o.isMesh || !o.userData.asset_id || !o.children.length || this.calibrated.includes(route))return;
      if(!['x','y','z','w','h','d'].every(k=>Number.isFinite(p[k])) || Math.min(p.w,p.h,p.d)<=0)return;
      o.scale.multiply(new THREE.Vector3(p.w/old.w,p.h/old.h,p.d/old.d));
      window.StudioFitControls?.(o,route);
      o.position.add(new THREE.Vector3(p.x-old.x,p.y-old.y,p.z-old.z));
      Object.assign(old,p);
      this.calibrated.push(route);
    });
    this.shelves=[];
    for(const [k,s] of Object.entries(this.layout.items)){
      for(const [z,r] of Object.entries(this.layout.zones)){
        if(r.kind!=='rack'||!k.startsWith(z.split('/')[0]+'/')||k.startsWith(z+'/'))continue;
        if(Math.abs(s.y-s.h/2-r.y-r.h/2)<.024&&Math.abs(s.x-r.x)<r.w/2&&Math.abs(s.z-r.z)<r.d/2)
          this.shelves.push([k,z]);
      }
    }
    super.install(root);
    this.powerSurfaces=this.meshes.filter(r=>
      (['midi2-booth-tv-observed','midi3-monitor-observed','led-wall-observed'].includes(r.info.kind)&&r.mesh.material.name.includes('152f44'))||
      (r.info.kind==='plthink-luxpad-k63h'&&r.mesh.material.name.includes('fcf6e8')));
    this.interior=new window.StudioInteriors(this);
    this.interior.apply(this.finish||'studio');
    document.getElementById('loading').hidden=true;
  }
  updateSurface(){
    super.updateSurface();
    this.updateCue?.(this.cue);
  }
  visibility(){
    super.visibility();

    const [id,z,u]=this.route;
    if(id&&!z&&!this.motion){
      for(const r of this.meshes)if(r.room!==id){
        r.mesh.visible=false;
        if(r.shadow)r.shadow.visible=false;
        if(r.edge)r.edge.visible=false;
      }
    }

    if(z&&!u&&this.shelves){
      const focus=id+'/'+z;
      for(const [item,rack] of this.shelves){
        if(!item.startsWith(focus+'/')&&rack!==focus)continue;
        for(const r of this.meshes){
          if(!((rack===focus&&r.key===item)||(item.startsWith(focus+'/')&&(r.key===rack||r.key.startsWith(rack+'/')))))continue;
          if(r.info.overlay_only||r.info.is_relief&&this.plates.get(r.key)?.edited)continue;
          if(!r.mesh.visible){r.mesh.visible=true;this.picks.push(r.mesh)}
        }
      }
    }
    for(const p of this.plates.values()){
      const dim=this.dims.get(p.standard);
      if(dim?.map){
        p.standard.map=dim.map;p.standard.needsUpdate=true;dim.map=null;dim.needsUpdate=true;
      }
    }

    if(this.tourState && this.tourState.room===id){
      for(const r of this.powerSurfaces)if(r.room===id){
        const d=this.tourState.devices.find(o=>o.route===r.key);
        if(!d)continue;
        if(!r.powered){
          r.powered=r.standard.clone();
          if(r.powered.emissive)r.powered.emissive.set(r.info.kind==='plthink-luxpad-k63h'?0x655b44:0x416d85);
        }
        r.mesh.material=d.on?r.powered:r.standard;
      }
    }
    this.interior?.update();
  }
  defaultPose(){
    let pose=super.defaultPose();
    if(!this.route.length&&this.compact){
      if(this.camera.aspect<.89){
        const v=(x,y,z)=>new THREE.Vector3(x,y,z);
        const q=new THREE.Quaternion().setFromAxisAngle(v(0,1,0),-1.54)
          .multiply(new THREE.Quaternion().setFromAxisAngle(v(1,0,0),-.94));
        const pts=[];
        for(const r of Object.values(this.layout.rooms))for(const x of [-1,1])for(const z of [-1,1])for(const y of [0,1.5])
          pts.push(v(r.x+x*r.w/2,y,r.z+z*r.d/2));
        pose=this.fit(pts,q,1.25,20);
        pose.center.addScaledVector(v(1,0,0).applyQuaternion(q),pose.distance*.012*this.camera.aspect);
      }else{
        const up=new THREE.Vector3(0,1,0).applyQuaternion(pose.rotation);
        pose.center.addScaledVector(up,-pose.distance*.025);
      }
    }
    return pose;
  }
  stateLabels(){
    if(!this.ops||!this.tags)return;
    for(const {button,key} of this.tags){
      const r=key.split('/')[0];
      if(!this.layout.rooms[r])continue;
      const s=this.ops.view(r);
      const match=s.devices.filter(d=>d.on&&(d.route===key||d.route.startsWith(key+'/')));
      const text=match.some(d=>d.activity)?'사용 중':match.length?(key===r&&s.phase==='use'?'준비':'ON '+match.length):'';
      if(text)button.dataset.running=text;else delete button.dataset.running;
    }
    this.requestFrame();
  }
  makeLabels(){
    super.makeLabels();
    for(const t of this.tags){
      const title=this.roomTitle?.(t.key);
      if(title)t.button.textContent=title;
    }
    this.stateLabels();
  }
  placeLabels(){
    super.placeLabels();
    if(this.eye||this.motion||!this.tags?.length)return;
    if(!this.route.length&&this.compact&&this.camera.aspect<.89&&
      this.pose.rotation.angleTo(this.basePose.rotation)<.02&&Math.abs(this.pose.distance-this.basePose.distance)<.05){

      const sorted=['M2','LED','ACT','M3','M5','M4','M1'].map(id=>this.tags.find(t=>t.key===id));
      for(const group of [sorted.slice(0,3),sorted.slice(3)]){
        let y0=11;
        for(const {button,node,path,anchor,key} of group){
          const p=this.project(anchor),left=key==='ACT'||key==='M2'||key==='LED',w=button.offsetWidth,h=button.offsetHeight;
          const x=left?8:this.width-8-w;
          const y=Math.max(y0,p.y-h/2+(key==='M1'?72:key==='ACT'?64:key==='M2'||key==='M3'?-64:key==='LED'||key==='M5'?-44:38));
          y0=y+h+10;
          button.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px)';
          path.setAttribute('d','M'+p.x+' '+p.y+'L'+(left?x+w:x)+' '+(y+h/2));
        }
      }
      return;
    }
    if(this.route.length!==1||this.width<560||this.height<285)return;
    const slab=this.rooms.get(this.route[0]);if(!slab)return;
    const rect=this.rect(slab.corners);
    const spots=this.tags.filter(t=>!t.button.hidden).map(t=>({...t,p:this.project(t.anchor)})).sort((a,b)=>a.p.x-b.p.x);
    if(!spots.length||Math.min(rect.left,this.width-rect.right)<Math.max(...spots.map(t=>t.button.offsetWidth))+19)return;
    const split=Math.ceil(spots.length/2);
    for(const [side,list] of [[-1,spots.slice(0,split)],[1,spots.slice(split)]]){
      list.sort((a,b)=>a.p.y-b.p.y);
      let floor=52;
      for(let i=0;i<list.length;i++){
        const {button,path,p}=list[i],w=button.offsetWidth,h=button.offsetHeight;
        const y=Math.min(Math.max(p.y-h/2,floor),this.height-8-(list.length-i)*(h+16));
        const x=side<0?rect.left-12-w:rect.right+12;
        floor=y+h+16;button.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px)';
        const end=side<0?x+w:x;
        path.setAttribute('d','M'+p.x+' '+p.y+'L'+(end-side*17)+' '+(y+h/2)+'H'+end);
      }
    }
  }

  cast(x,y){
    if(!this.picks?.length)return '';
    this.rays.setFromCamera(new THREE.Vector2(x/this.width*2-1,1-y/this.height*2),this.camera);
    const key=this.rays.intersectObjects(this.picks,false)[0]?.object.userData.pickKey||'';
    return this.route.length?key:key.split('/')[0];
  }
  bind(){
    super.bind();
    this.canvas.onpointerup=e=>{
      const p=this.pointer.get(e.pointerId);
      this.pointer.delete(e.pointerId);
      if(!p||p.travel>=5||e.button!==0||this.motion)return;
      if(this.surface&&!this.surface.hidden){
        const b=this.surface.getBoundingClientRect();
        if(e.clientX>=b.left&&e.clientX<=b.right&&e.clientY>=b.top&&e.clientY<=b.bottom)return;
      }
      let key=this.cast(e.offsetX,e.offsetY);
      if(this.route[2]&&!key){
        this.rays.setFromCamera(new THREE.Vector2(e.offsetX/this.width*2-1,1-e.offsetY/this.height*2),this.camera);
        const hit=this.rays.intersectObjects(this.meshes.filter(r=>r.room===this.route[0]&&r.mesh.visible&&r.key.includes('/')).map(r=>r.mesh),false)[0];
        key=hit?.object.userData.pickKey||'';
      }
      if(key!==this.route.join('/'))this.select(key?key.split('/'):[],this.canvas);
    };
  }
  loadFaces(room){
    for(const [key,plate] of this.plates){
      if(plate.room!==room)continue;
      if(plate.standard)plate.mesh.material=plate.standard;
      const item=this.layout.items[key];
      if(!item)continue;
      const path=this.data.assets[item.asset].primary;
      const state=this.panelState?.(key,path);
      const signature=JSON.stringify(state?.values||{});
      if(plate.signature===signature&&plate.assigned)continue;
      plate.signature=signature;
      if(state&&Object.keys(state.values).length){
        const config=this.panelConfig(key,path);
        if(config){
          const svg=window.ArtworkEditor.exportSVG({...config,initialState:state});
          plate.edited=true;
          this.texture(key,Symbol(key),'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg),true);
          continue;
        }
      }
      plate.edited=false;
      if(!plate.info.overlay_only)this.texture(key,path,window.StudioSceneTextures[path],false);
    }
  }
  destroy(){
    for(const r of this.powerSurfaces||[])r.powered?.dispose();
    this.interior?.dispose();
    super.destroy();
  }
};


;

"use strict";

(()=>{
  const T=window.THREE;
  const lcdMaps=[];
  function screen(on){
    if(lcdMaps[+on])return lcdMaps[+on];
    const c=document.createElement("canvas");
    c.width=490;c.height=240;
    const ctx=c.getContext("2d");
    ctx.fillStyle=on?"#5d78ba":"#172332";
    ctx.fillRect(0,0,c.width,c.height);

    if(on){
      ctx.fillStyle="#6e8dd6";ctx.fillRect(0,0,490,50);
      ctx.fillStyle="#2a78aa";ctx.fillRect(300,76,160,90);
      ctx.fillStyle="#c2d2e7";
      for(const [x,y,w,h] of [[3,3,8,1.3],[14,3,12,1.2],[3,7,9,2.5],[15,7,12,2.5],
        [3,12,5,3],[10,12,8,3],[20,12,7,3],[3,17,7,3],[13,17,10,3]]){
        ctx.globalAlpha=y<4?.62:.83;ctx.fillRect(x*10,y*10,w*10,h*10);
      }
    }
    const map=new T.CanvasTexture(c);
    map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;
    return lcdMaps[+on]=map;
  }
  function rounded(w,h,d,r,b,segments=5){


    const g=new T.BufferGeometry(),positions=[],triangles=[];
    const n=(segments+1)*4;
    b=Math.min(r*.88,d*.46,b);
    for(const [z,inset] of [[-d/2,b],[-d/2+b,0],[d/2-b,0],[d/2,b]]){
      for(let j=0;j<4;j++){
        const u=(j===0||j===3?1:-1)*(w/2-r);
        const v=(j<2?1:-1)*(h/2-r);
        for(let a=0;a<=segments;a++){
          const f=(j+a/segments)*Math.PI/2;
          positions.push(new T.Vector3(u+(r-inset)*Math.cos(f),v+(r-inset)*Math.sin(f),z));
        }
      }
    }
    for(let j=0;j<3;j++)for(let i=0;i<n;i++){
      const a=j*n+i,k=j*n+(i+1)%n;
      triangles.push(a,k,k+n,k+n,a+n,a);
    }

    for(let j=0;j<2;j++){
      const start=positions.length;
      positions.push(...positions.slice(j*3*n,j*3*n+n));
      const center=positions.length;
      positions.push(new T.Vector3(0,0,j?d/2:-d/2));
      for(let i=0;i<n;i++){
        const a=start+i,k=start+(i+1)%n;
        triangles.push(center,j?a:k,j?k:a);
      }
    }
    g.setFromPoints(positions);g.setIndex(triangles);g.computeVertexNormals();return g;
  }
  window.buildSignage=function(parent,spec){
    const body=parent.children.find(o=>!o.userData.is_face);
    if(!body||body.userData.observedConsole)return;
    const info={...body.userData,observedConsole:true};
    for(const o of [...parent.children])if(!o.userData.is_face)parent.remove(o);
    const {w,h,d}=spec,ux=w/272,uy=h/48,uz=uy,base=d/2-9*uz;
    const dx=x=>(x-380)*ux,dy=y=>(169-y)*uy;
    const mats=new Map(),geo=new Map();
    function make(id,g,c,x,y,z,part=id){
      let m=c;
      if(typeof c==='string'){
        if(!mats.has(c))mats.set(c,new T.MeshStandardMaterial({
          color:c,metalness:c==='#708091'?.4:.12,roughness:.65
        }));
        m=mats.get(c);
      }
      const o=new T.Mesh(g,m);
      o.name=id;o.userData={...info,partId:part};
      o.position.set(x,y,z);parent.add(o);return o;
    }
    function rect(id,c,x,y,width,height,depth,rise,radius,part,segments){
      const size=Math.min(width*ux,height*uy),r=Math.min(radius*uy,size*.49999);
      const j=[width,height,depth,r,segments].join('/');
      if(!geo.has(j))geo.set(j,rounded(width*ux,height*uy,depth*uz,r,r*.36,segments));
      return make(id,geo.get(j),c,dx(x),dy(y),base+(rise-depth*.5)*uz,part);
    }
    const dark='#20242b',ink='#0f151a',iron='#323943',metal='#708091',light='#a2afb8';

    const depth=d/uz-9-3.9;
    rect('console-visible-top-plane','#2e3239',380,169,266,47.6,depth,-3.9,1.7);
    rect('console-faceplate',metal,380,169,272,48,4.6,0,2.1);
    rect('console-upper-bezel',light,380,146.55,267,.53,.35,.18,.24);
    rect('console-bottom-bezel','#929ea4',380,191.6,267,.52,.35,.18,.24);
    const tab=rect('console-label-top-frame','#bbbdb9',265,169,19,5,.16,0,.4);
    tab.rotation.x=-Math.PI/2;tab.position.set(dx(265),23.84*uy,-d*.41);
    rect('console-left-recess',ink,301,169,98,39,.65,.36,4.3);
    rect('console-left-inset',iron,301,169,96.9,37.7,.38,.58,4.1);
    rect('console-right-recess',ink,441,169,140,39,.65,.36,4.3);
    rect('console-right-inset','#24282b',441,169,138.7,37.7,.38,.58,4);
    for(const side of ['left','right']){
      const x=side==='left'?263.5:500.6;
      for(let j=0;j<8;j++){
        const id='console-vent-'+side+'-'+j;
        rect(id+'-lip','#45494c',x,155.6+3.43*j,12.8,1.9,.53,.82,.9,id);
        rect(id,ink,x,155.2+3.43*j,12.8,1.38,.46,.95,.66,id);
      }
    }
    rect('console-left-rack-screw','#828793',247.7,157,3.3,3.35,.9,.6,1.7,undefined,11);
    rect('console-screw-cross-h',dark,247.7,157,2.2,.46,.27,.74,.2);
    rect('console-screw-cross-v',dark,247.7,157,.46,2.2,.28,.75,.2);
    rect('console-display-frame',ink,305.7,168.8,59,32.2,1.7,1.45,1.9);
    rect('console-display-rim','#53616b',305.7,168.4,53.4,27.9,.41,1.7,.96);
    rect('console-display-window','#0e1920',305.7,168.4,52,26.9,.44,1.94,.65);
    make('console-lcd',new T.PlaneGeometry(49*ux,24*uy),
      new T.MeshBasicMaterial({map:screen(false)}),dx(305.7),dy(168.4),base+2.08*uz,'console-lcd-state');
    rect('console-sticker-above-encoder','#e0c947',362.1,154.5,17.7,4.6,.28,.21,.68);
    for(const [id,c,diam,depth,rise] of [
      ['rim','#556370',15,1.1,.86],['seat',ink,13.5,1.7,1.6],
      ['barrel','#1c2129',11.6,7.6,8.7],['end','#444b54',10.3,.71,9]]){
      rect('console-encoder-'+id,c,362.6,170,diam*uy/ux,diam,depth,rise,diam/2,'console-encoder',12);
    }
    rect('console-left-button-mount',ink,402.9,169.9,22.6,31.8,1.2,1.17,1.4);


    for(let i=0;i<2;i++)for(let j=0;j<4;j++){
      const id='console-field-key-'+(i+1)+'-'+(j+1),x=397.9+i*10.1,y=158.9+7.15*j;
      rect(id+'-base','#3e444c',x,y,9.06,6.53,1,1.87,.88,id);
      rect(id,'#21262b',x,y,7.94,5.66,2.8,4.16,.91,id);
      rect(id+'-mark','#c4c7c0',x,y-.92,4.41,.87,.14,4.25,.3,id);
    }
    rect('console-right-bank-visible-top',ink,436,169.9,31.5,31.8,1.1,1.17,1.4);
    for(let i=0;i<2;i++)for(let j=0;j<3;j++){
      rect('console-key-edge-fragment-'+(1+3*i+j),'#959d9b',423.7+25.1*i,163.8+7.42*j,3,1.1,.55,1.63,.36);
    }
    const sw='console-power-switch';
    rect('console-power-bezel','#8e9698',476.5,168,18.8,22.8,1.13,1.51,2.5,sw);
    rect('console-power-seat',ink,476.5,168,17.3,21.3,1.9,2.9,2,sw);
    rect('console-power-recess','#434852',476.5,168,12.4,17.3,1,3.21,1.3,sw);
    for(const [id,c,y,W,H,D,Z,R] of [
      ['console-rocker-face',dark,168,10.8,16,4,6.22,1.15],
      ['console-rocker-ridge',light,173,8,.85,.24,6.4,.34]
    ]){
      const o=rect(id,c,476.5,y,W,H,D,Z,R,sw);
      o.userData.switchZ=o.position.z;o.userData.travel=1.94*uz;
    }
    parent.updateMatrixWorld(true);return parent;
  };
  window.powerSignage=function(parent,on){

    for(const o of parent.children){
      if(o.userData.partId==='console-lcd-state'){
        const map=screen(!!on);
        if(o.material.map!==map)o.material.map=map;
      }
      if(o.userData.switchZ!=null){
        o.position.z=o.userData.switchZ-(on?o.userData.travel:0);
      }
    }
  };
})();


;

"use strict";



(()=>{
  const T=window.THREE;
  function rounded(w,h,d,r,b,segments=5){


    const g=new T.BufferGeometry(),positions=[],triangles=[];
    const n=(segments+1)*4;
    b=Math.min(r*.88,d*.46,b);
    for(const [z,inset] of [[-d/2,b],[-d/2+b,0],[d/2-b,0],[d/2,b]]){
      for(let j=0;j<4;j++){
        const u=(j===0||j===3?1:-1)*(w/2-r);
        const v=(j<2?1:-1)*(h/2-r);
        for(let a=0;a<=segments;a++){
          const f=(j+a/segments)*Math.PI/2;
          positions.push(new T.Vector3(u+(r-inset)*Math.cos(f),v+(r-inset)*Math.sin(f),z));
        }
      }
    }
    for(let j=0;j<3;j++)for(let i=0;i<n;i++){
      const a=j*n+i,k=j*n+(i+1)%n;
      triangles.push(a,k,k+n,k+n,a+n,a);
    }

    for(let j=0;j<2;j++){
      const start=positions.length;
      positions.push(...positions.slice(j*3*n,j*3*n+n));
      const center=positions.length;
      positions.push(new T.Vector3(0,0,j?d/2:-d/2));
      for(let i=0;i<n;i++){
        const a=start+i,k=start+(i+1)%n;
        triangles.push(center,j?a:k,j?k:a);
      }
    }
    g.setFromPoints(positions);g.setIndex(triangles);g.computeVertexNormals();return g;
  }

  const memo=new Map();
  function paint(key,w,h,fn){
    if(!memo.has(key)){
      const c=document.createElement('canvas');c.width=w;c.height=h;
      const ctx=c.getContext('2d');fn(ctx,w,h);
      const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.anisotropy=4;
      memo.set(key,t);
    }
    return memo.get(key);
  }
  function tint(on){
    return paint('rotor-'+on,420,420,(ctx,w,h)=>{
      ctx.translate(w/2,h/2);ctx.scale(7,7);
      ctx.fillStyle='#191c21';ctx.fillRect(-30,-30,60,60);
      ctx.beginPath();ctx.arc(0,0,28,0,2*Math.PI);ctx.strokeStyle='#3e464e';ctx.lineWidth=.73;ctx.stroke();
      for(let i=0;i<7;i++){
        ctx.rotate(Math.PI*2/7);ctx.beginPath();ctx.moveTo(2,-4);
        ctx.quadraticCurveTo(7.5,-20.88,11.7,-18.85);ctx.quadraticCurveTo(19.8,-13.34,12.9,-4.93);
        ctx.quadraticCurveTo(6.3,-5,4,1);ctx.closePath();ctx.fillStyle='#42454a';ctx.fill();
      }
      if(on){
        ctx.globalCompositeOperation='lighter';
        for(const [x,y,c] of [[2,-14,'#78c860'],[11,8,'#da475c'],[-9,7,'#495dc6']]){
          const g=ctx.createRadialGradient(x,y,0,x,y,17.2);
          g.addColorStop(0,c);g.addColorStop(.35,c+'aa');g.addColorStop(1,c+'00');
          ctx.fillStyle=g;ctx.fillRect(-32,-32,64,64);
        }
      }
    });
  }
  function meshGrid(ctx,w,h){
    ctx.lineWidth=4;ctx.strokeStyle='#292b2f';
    for(const dir of [-1,1])for(let i=-2*h;i<h*2;i+=70){
      ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i+dir*h*.78,h);ctx.stroke()
    }
    ctx.globalAlpha=.5;ctx.fillStyle='#3c4044';
    for(let a=0;a<w;a+=5)for(let b=0;b<h;b+=5)ctx.fillRect(a,b,2,2);
  }
  window.buildCartDevice=function(parent,spec){
    const body=parent.children.find(o=>!o.userData.is_face),id=body?.userData.asset_id;
    if(!['led-pc-visible','led-optical-visible'].includes(id)||body.userData.cart)return;
    const info={...body.userData,cart:true};
    for(const o of [...parent.children])if(!o.userData.is_face)parent.remove(o);
    const {w,h,d}=spec;
    const mats=new Map(),geos=new Map();
    let sliding=false;
    function add(name,c,g,x,y,z,part=name){
      if(typeof c==='string'){
        if(!mats.has(c))mats.set(c,new T.MeshStandardMaterial({color:c,metalness:.15,roughness:.64}));
        c=mats.get(c);
      }
      const o=new T.Mesh(g,c);o.name=name;o.position.set(x,y,z);
      o.userData={...info,partId:part};
      if(sliding){o.userData.trayZ=z;o.userData.run=d*.885}
      parent.add(o);return o;
    }
    function plate(name,c,x,y,z,W,H,D,R,top=false,part){
      const key=[W,H,D,R].join('/'),r=Math.min(W*.49999,H*.49999,R);
      if(!geos.has(key))geos.set(key,rounded(W,H,D,r,r*.33,R>=Math.min(W,H)*.49?10:4));
      const m=add(name,c,geos.get(key),x,y,z,part);
      if(top)m.rotation.x=-Math.PI/2;return m;
    }
    const flat=(name,c,x,y,z,W,D,H,r,part)=>plate(name,c,x,y,z,W,D,H,r,true,part);
    const ink='#0c1014',dark='#20242a',trim='#393d42',rim='#585d66',silver='#aeb5bb';
    if(id==='led-pc-visible'){
      const z=d/2,y=h/2;
      plate('pc-main',dark,0,-.003,-.021,w,h-.006,d-.042,.008);
      plate('pc-front',trim,0,-.003,z-.024,w,h-.008,.037,.009);
      plate('pc-inset',ink,0,-.002,z-.015,w*.94,h*.952,.023,.009);

      for(let j=0;j<3;j++){
        const name='pc-visible-fan-'+(j+1),cy=(1-j)*h*.299;
        const size=h*.296;
        const rotor=add(name,new T.MeshBasicMaterial({map:tint(false)}),new T.PlaneGeometry(size,size),0,cy,z-.003);
        rotor.userData.rgbFan=true;
        plate(name+'-hub','#242931',0,cy,z-.0023,size*.19,size*.19,.0013,size*.1);
        plate(name+'-pin','#343942',0,cy,z-.0017,size*.138,size*.138,.001,size*.1);
      }
      add('pc-grille',new T.MeshBasicMaterial({map:paint('grille',650,1480,meshGrid),transparent:true,depthWrite:false}),new T.PlaneGeometry(w*.938,h*.95),0,-.002,z-.0008);
      flat('pc-top',dark,0,y-.005,-.010,w*.99,d-.024,.004,.006);
      flat('pc-top-inset',trim,0,y-.002,-.051,w*.92,d*.68,.002,.005);
      for(const [i,x] of [-.1,.027].entries())flat('pc-top-sticker-'+i,silver,.109,y-.0008,x,.044,.026,.0006,.001);
      flat('pc-top-asset-sticker',silver,.091,y-.0008,.265,.099,.029,.0008,.002);
      flat('pc-yellow-tag','#c8ac42',-.003,y-.0008,.265,.071,.016,.0008,.002);

      const sx=a=>(a-325)*w/650,Z=z-.094;
      flat('m60-io-panel','#25282d',0,y-.003,Z,w*.958,.07,.003,.004);
      for(const [id,x,R] of [['power-button',53,17],['reset-button',156,12],['led-button',229,12],['mic-jack',303,7],['headphone-jack',358,7]]){
        const a='m60-'+id,r=R*w/650;
        flat(a+'-bezel',rim,sx(x),y-.0016,Z,r*2+.003,r*2+.003,.002,r+.002,a);
        flat(a,id.includes('jack')?ink:trim,sx(x),y-.00075,Z,r*2,r*2,.0015,r,a);
      }
      flat('m60-activity-lens',ink,sx(91),y-.00075,Z-.006,.0035,.0035,.0015,.002);
      flat('m60-power-lens',new T.MeshBasicMaterial({color:0x1e2833}),sx(91),y-.00075,Z+.006,.0035,.0035,.0015,.002);
      for(const [i,a] of [429,496,563].entries()){
        const name='m60-usb-'+i;
        flat(name+'-bezel',rim,sx(a),y-.0016,Z,.011,.018,.002,.001);
        flat(name+'-port',ink,sx(a),y-.0011,Z,.009,.016,.0017,.001);
        flat(name+'-insert',i===2?'#437bb3':trim,sx(a)-.002,y-.0005,Z,.0027,.014,.0008,.0005);
      }
    }else{
      const z=d/2,y=h/2;
      flat('drive-underpan',silver,0,-y+.004,0,w,d,.008,.013);
      flat('aluminum-top-cover','#bfc3c8',0,y-.004,0,w,d,.008,.013);
      for(const i of [-1,1])flat('drive-side-'+i,silver,(w*.5-.004)*i,0,0,.008,d-.01,h-.006,.004);
      plate('drive-rear',dark,0,0,-z+.004,w-.014,h-.01,.007,.003);
      plate('drive-slot-shadow',ink,0,0,z-.032,w-.014,h-.014,.003,.003);
      sliding=true;
      flat('tray-carrier',dark,-.033,-.008,-.001,w*.74,d*.90,.01,.009);
      for(const i of [-1,1])flat('drawer-slider-rail-'+i,rim,-.033+i*w*.353,-.002,-.001,.004,d*.87,.002,.001);
      flat('disc-seat',trim,-.033,-.002,-.001,.216,.216,.002,.109);
      flat('drive-transport',silver,-.036,.0002,.025,.168,.154,.003,.04);

      const vents=[[-132,-117],[-119,-114],[-141,-101],[-129,-101],[-119,-101],[-108,-101],
        ...[[-121,9,-70],[-111,6,-41],[-101,3,12],[-91,3,12],[-81,1,12]].flatMap(([z,n,x])=>
          Array.from({length:n},(_,i)=>[x+i*15,z]))];
      vents.forEach(([u,v],i)=>{
        let x=u*.001,z=v*.001,r=i<6?.00255:.00184;
        const height=Math.hypot(x+.033,z+.001)<.105?-.00085:-.00285;
        flat('tray-vent-'+i,ink,x,height,z,r*2,r*2,.0004,r);
      });
      [[-96,-25],[-86,-29],[-56,-35],[-42,-39],[11,-37],[26,-9],[36,12],[37,34],[5,83]].forEach(([u,v],i)=>{
        const x=u*.001,z=v*.001;
        flat('transport-recess-'+i,rim,x,.00186,z,.009,.009,.0006,.0045);
        flat('transport-fastener-'+i,i%3===0?silver:dark,x,.0022,z,.005,.005,.0005,.0025);
      });
      flat('flex-cable-visible','#c8a671',-.096,.0026,.065,.043,.012,.0007,.0007).rotation.z=.39;
      for(let i=0;i<4;i++)flat('flex-conductor-'+i,'#936f3f',-.096,.0031,.061+i*.0026,.038,.0008,.0004,.00025).rotation.z=.39;
      flat('laser-guide',rim,-.062,.0023,.045,.031,.106,.002,.003).rotation.z=-.55;
      flat('laser-carriage',dark,-.062,.0039,.045,.032,.029,.002,.004);
      flat('optical-window','#485869',-.062,.0051,.045,.009,.009,.001,.0045);
      for(const [i,r] of [.031,.025,.020,.012].entries())flat('disc-hub-'+i,[ink,silver,dark,ink][i],-.013,.004+.002*i,-.003,r*2,r*2,.004,r);
      for(let i=0;i<6;i++){
        const q=i*Math.PI/3;
        flat('hub-dimple-'+i,rim,-.013+Math.cos(q)*.015,.0099,-.003+Math.sin(q)*.015,.0038,.0038,.0014,.002);
      }
      plate('tray-push-example',dark,0,0,z-.008,w*.951,h*.64,.011,.003);
      const lettering=paint('drive-print',1404,125,(ctx)=>{
        ctx.font='bold 43px sans-serif';ctx.fillStyle='#b7babf';ctx.textAlign='center';
        for(const [x,t] of [[21,'CD'],[44,'RW'],[68,'DVD'],[94,'Blu-ray'],[206,'NEXTU']])ctx.fillText(t,x*6,78);
      });
      add('drive-markings',new T.MeshBasicMaterial({map:lettering,transparent:true,depthWrite:false}),new T.PlaneGeometry(w*.94,.026),0,0,z-.0023,'tray-push-example');
      const X=n=>(n/234-.5)*w*.94;
      plate('closed-drive-status-lens','#585b5d',X(126.95),0,z-.002,.011,.006,.002,.001);
      plate('closed-drive-eject-cap','#505257',X(151),0,z-.002,.032,.013,.004,.002);
      plate('closed-drive-emergency-hole',ink,X(175.5),0,z-.002,.003,.003,.002,.0015);
    }
    parent.updateMatrixWorld(true);return parent;
  };
  window.powerCartDevice=function(parent,on){
    for(const o of parent.children){
      if(o.userData.rgbFan)o.material.map=tint(!!on);

      if(o.name==='m60-power-lens')o.material.color.set(on?0xecece5:0x1e2833);
    }
  };
  window.setCartTray=function(parent,open){
    for(const o of parent.children)if(o.userData.trayZ!=null)o.position.z=o.userData.trayZ+(open?o.userData.run:0);
  };
})();


;

"use strict";



(()=>{
  const T=THREE,cache=new Map();
  function silk(key,w,h,draw){
    if(!cache.has(key)){
      const c=document.createElement('canvas'),ctx=c.getContext('2d');
      c.width=w*4;c.height=h*4;ctx.scale(4,4);
      ctx.fillStyle=ctx.strokeStyle='#e9eceb';draw(ctx);
      const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4;
      cache.set(key,new T.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false}));
    }
    return cache.get(key);
  }

  function socket(profile,n=40){
    const g=new T.BufferGeometry(),pos=[],indices=[];
    for(let k=1;k<profile.length;k++){
      const a=pos.length;
      for(const [x,r] of [profile[k-1],profile[k]])for(let i=0;i<n;i++){
        const angle=i*2*Math.PI/n;
        pos.push(new T.Vector3(x,r*Math.sin(angle),r*Math.cos(angle)));
      }
      for(let i=0;i<n;i++){
        const p=a+i,q=a+(i+1)%n;
        indices.push(p,q,q+n,p,q+n,p+n);
      }
    }
    g.setFromPoints(pos);g.setIndex(indices);g.computeVertexNormals();return g;
  }
  const lensByModel=new WeakMap();
  window.buildConverter=function(parent,spec){
    const id=spec.asset,source=id==='blackmagic-sdi-to-hdmi-12g';
    if((!source&&id!=='blackmagic-hdmi-to-sdi-12g')||parent.userData.converter)return;
    const body=parent.children.find(o=>o.isMesh&&!o.userData.is_face);
    if(!body)return;
    const d=spec.d,u=d/272,v=d/366,w=357*u,h=199*v,left=-145*u,right=left+w;

    parent.userData.converter=true;
    for(const child of [...parent.children])if(!child.userData.is_face)parent.remove(child);
    const materials={};
    function mesh(name,geometry,color,x,y,z){
      const mat=typeof color!=='string'?color:materials[color]??=new T.MeshStandardMaterial({
        color,roughness:.55,metalness:.19,side:T.DoubleSide});
      const m=new T.Mesh(geometry,mat);m.name=name;
      m.userData={...body.userData,name};m.position.set(x,y,z);parent.add(m);return m;
    }
    const steel='#b7bdc2',dark='#101419',edge='#485259',aluminum='#353a40',black='#06080b';
    const box=(name,color,x,y,z,W,H,D)=>mesh(name,new T.BoxGeometry(W,H,D),color,x,y,z);
    box('anodised-case',aluminum,left+w/2,0,0,w,h,d);
    for(const sign of [-1,1]){
      box('top-seam-'+sign,dark,left+w/2,h/2,sign*131*u,w,.24*u,.9*u);
      box('fold-'+sign,edge,left+w/2+sign*175.5*u,h/2,0,.85*u,.24*u,d-2*u);
      box('end-bezel-'+sign,dark,(sign>0?right:left),0,0,1.1*v,h-11*v,d-8*v);
      box('end-panel-'+sign,aluminum,(sign>0?right:left)+sign*.58*v,0,0,.62*v,h-16*v,d-12*v);
    }
    const top=silk(id,357,272,c=>{
      c.font='18.15px Arial';c.textAlign='right';c.fillText('Blackmagicdesign',313,64);
      c.lineWidth=1.43;
      for(const y of [32,50.5,69]){c.beginPath();c.roundRect(316,y,15,15,3.4);c.stroke()}
      c.textAlign='left';c.font='bold 22.6px Arial';c.fillText('Micro Converter',54,126);
      c.font='bold 31.2px Arial';c.fillText(source?'SDI to HDMI 12G':'HDMI to SDI 12G',54,160);
      c.font='bold 10.2px Arial';c.fillText(source?'SDI IN':'SDI OUT',12,86);
      c.fillText(source?'SDI LOOP OUT':'SDI OUT',12,191);
      c.textAlign='right';c.fillText(source?'HDMI OUT':'HDMI IN',347,197);
    });
    mesh('converter-silk',new T.PlaneGeometry(w,d),top,left+w/2,h/2+u*.3,0).rotation.x=-Math.PI/2;
    for(const [i,y] of [82,187].entries()){
      const z=(y-136)*u,prefix=source?(i?'sdi-loop-out':'sdi-in'):'sdi-out-'+(i+1);
      const tube=(part,points,color,n)=>mesh(prefix+'-'+part,socket(points.map(([x,r])=>[-x*u,r*v]),n),color,left,0,z);
      tube('nut',[[1,52],[4,55],[12,55],[17,42],[17,34]],steel,6);
      tube('collar',[[16,40],[20,40],[21,36]],edge);
      tube('body',[[18,36.8],[66,36.8],[67,35],[67,32.1],[51,32.1],[51,0]],steel);
      tube('recess',[[51.4,0],[51.4,32],[66,32],[66,26.4],[55,26.4],[55,0]],dark);
      tube('dielectric',[[55,18.5],[64,18.5],[64,4.5],[55,4.5]],'#dbdcd8');
      tube('centre',[[59,0],[59,4.5],[62,4.5],[62,3],[60,3],[60,0]],'#a79460');
      const tabs=socket([[-44*v,0],[-44*v,6*v],[44*v,6*v],[44*v,0]],16);
      mesh(prefix+'-lock-pin',tabs,steel,left-46*u,0,z).rotation.z=Math.PI/2;
    }

    const port=(name,x,y,offset,c,geo)=>{
      const o=mesh(name,geo,c,right+offset*v,(99.5-y)*v,(183-x)*v);
      o.rotation.y=Math.PI/2;return o;
    };
    const polygon=points=>new T.ShapeGeometry(new T.Shape(points.map(([x,y])=>new T.Vector2(x*v,-y*v))));
    port('hdmi-shell',106,117,1.4,steel,polygon([[-63,-24],[63,-24],[63,8],[46,24],[-46,24],[-63,8]]));
    port('hdmi-cavity',106,117,1.8,black,polygon([[-57,-20],[57,-20],[57,8],[43,18],[-43,18],[-57,8]]));
    port('hdmi-tongue',106,116.4,2.4,edge,new T.BoxGeometry(92*v,6.3*v,.65*v));
    const pin=new T.BoxGeometry(1.25*v,3*v,.3*v);
    for(let i=0;i<19;i++)port('hdmi-contact-'+(i+1),65+i*4.55,115.7,2.95,'#c9a954',pin);
    function capsule(width,height){
      const s=new T.Shape(),r=height*v/2,a=width*v/2-r;
      s.absarc(a,0,r,-Math.PI/2,Math.PI/2,false);s.absarc(-a,0,r,Math.PI/2,1.5*Math.PI,false);
      return new T.ShapeGeometry(s);
    }
    port('usb-c-shell',276.5,130.5,1.4,steel,capsule(75,33));
    port('usb-c-cavity',276.5,130.5,1.8,black,capsule(65,23));
    port('usb-c-tongue',276.5,130.5,2.4,edge,new T.BoxGeometry(49*v,5*v,.65*v));
    port('power-ring',333,136,1.4,dark,capsule(14.2,14.2));
    const lamp=new T.MeshBasicMaterial({color:0x3d3e3c});
    port('usb-power-emission',333,136,1.8,lamp,capsule(8.5,8.5));
    lensByModel.set(parent,lamp);
    const label=silk('usb-power',78,40,c=>{
      c.textAlign='center';c.font='bold 13px Arial';c.fillText('USB',39,14);
      c.font='bold 12.5px Arial';c.fillText('POWER',39,32);
    });
    port('usb-power-silk',276,88,1.45,label,new T.PlaneGeometry(78*v,40*v));
    parent.updateMatrixWorld(true);
  };
  window.powerConverter=(model,selector)=>{
    const index=Number(selector);
    lensByModel.get(model)?.color.set(index===1||index===2?0xffffff:0x3d3e3c);
  };
})();



;


(function(root){
'use strict';
const notes=Object.create(null);
function add(rooms,mode,id,part,purpose,link,check){
  for(const r of rooms.split(' ')){
    const k=r+'/'+mode+'/'+id;
    if(notes[k])throw Error('Duplicate lesson '+k);
    notes[k]=Object.freeze({purpose,part,link,check});
  }
}
function section(rooms,mode,lines){
  for(const line of lines.trim().split('\n')){
    const fields=line.split('|');
    if(fields.length!==5)throw Error(line);
    add(rooms,mode,...fields);
  }
}
const solo='M4 M5';
const open=(rooms,lines)=>section(rooms,'open',lines),close=(rooms,lines)=>section(rooms,'close',lines);
open('M1',`
entry|예약표 · 조정실|다른 촬영을 보호합니다.|송출 PC는 다른 작업에도 사용합니다.|녹화·송출·다른 사용자 작업 여부를 확인했나요?
rack|하단 SEQUENCE|조정실의 기본 전원을 공급합니다.|월판넬보다 하단 순차전원기가 먼저입니다.|하단 표시창에서 시동이 시작됐나요?
ready|PSQ-100 표시창|전원 공급이 끝났는지 봅니다.|시동이 끝나야 월판넬을 켤 수 있습니다.|전압이 보이고 지정 채널의 시동이 끝났나요?
wall|빨간 전원 스위치|촬영 구역의 전원을 준비합니다.|다음은 R/D에서 구역별 회로를 확인합니다.|월판넬의 빨간 스위치가 켜졌나요?
rd|구역별 로커|촬영할 구역만 켭니다.|구역 전원을 확인한 뒤 DISCO를 조작합니다.|해당 로커 바로 위 표시등이 켜졌나요?
pc|송출 PC 본체|영상과 소리를 OBS에서 받습니다.|THEIA 출력과 DM3 음량을 OBS에서 확인합니다.|송출 PC에 Windows 바탕화면이 보이나요?
theia|PVW · PGM 화면|송출할 영상을 고릅니다.|PVW는 미리보기, PGM은 OBS와 대조할 출력입니다.|멀티뷰와 실제 출력 화면을 볼 수 있나요?
camera|LCD 안쪽 POWER|촬영 영상을 준비합니다.|카메라 구도는 THEIA 미리보기에서도 확인합니다.|LCD에 현재 촬영 구도가 보이나요?
video|PGM · OBS 프로그램|선택한 장면이 전달되는지 봅니다.|THEIA의 최종 출력과 OBS 영상을 비교합니다.|두 화면에서 같은 손동작이 보이나요?
mic|송신기 · 음량 막대|말소리가 녹화까지 전달되는지 봅니다.|수신기, DM3, OBS 순으로 신호를 따라갑니다.|말할 때 세 곳의 음량 막대가 움직이나요?
remote|미리보기|촬영 영상을 먼저 확인합니다.|선택한 장면을 미리보기에 표시합니다.|해당 장면이 온전히 보이나요?
`);
close('M1',`
stop|기록 시간 · 송출 상태|이번 촬영의 기록을 마칩니다.|OBS와 캠코더, THEIA의 기록은 각각 확인합니다.|사용한 기기마다 기록이 멈췄나요?
save|저장 사본|보관할 촬영본의 누락을 찾습니다.|PC·SD·USB에서 사용한 저장 위치를 대조합니다.|사본의 처음과 끝에 영상과 소리가 있나요?
disconnect|미리보기|미리보기를 마칩니다.|재생을 멈추고 미리보기를 닫습니다.|창이 닫혔나요?
mute|송신기 · 대여품|종료 소음과 분실을 줄입니다.|DM3 음량을 낮춘 뒤 마이크를 정리합니다.|음량이 낮고 대여한 장비를 반납했나요?
camera|카드 표시 · POWER|카드 기록을 보호합니다.|카메라 자체 저장은 OBS와 별개입니다.|주황색 점멸이 멎은 뒤 본체 표시가 꺼졌나요?
theia|USB 기록 · 전원|영상 기록이 끊기는 것을 막습니다.|USB 저장을 마친 뒤 영상 출력을 종료합니다.|USB 기록이 끝나고 본체가 꺼졌나요?
rd|구역별 로커|사용한 회로만 정리합니다.|DISCO 종료 후 월판넬을 끄기 전 단계입니다.|해당 표시등이 꺼지고 다른 회로는 그대로인가요?
wall|빨간 전원 스위치|월판넬 전원을 정리합니다.|사용한 R/D 회로와 하단 전원 사이 단계입니다.|월판넬 스위치가 꺼졌나요?
rack|하단 SEQUENCE|공급 전원을 마지막에 끕니다.|월판넬과 개별 장비 종료가 먼저입니다.|하단 표시창에서 종료 상태가 보이나요?
finish|하단 표시창 · 인계 기록|다음 담당자에게 상태를 전달합니다.|채널 표시와 남겨 둔 전원을 대조합니다.|유지한 전원과 미해결 사항을 기록했나요?
`);
const keys=['POWER','RUN/EDIT','P1','P2','P3'];
const keyAt=i=>'①②③④⑤⑥⑦⑧'[i]+' '+keys[i];
keys.forEach((name,i)=>{
  const id='disco-'+name.split('/')[0].toLowerCase(), part=keyAt(i);
  add('M1','open',id,part,i?'가상 조명 설정 순서를 따릅니다.':'조명 제어기를 준비합니다.',i?'이전 조작은 '+keyAt(i-1)+'입니다.':'R/D 구역 전원부터 확인합니다.',part+'의 표시와 조작 위치가 일치하나요?');
  add('M1','close',id,part,i?'조명 설정을 역순으로 대조합니다.':'조명 제어를 마칩니다.',i?'번호 대조가 끝나면 POWER를 끕니다.':'다음은 사용한 R/D 회로입니다.',i?part+'의 마감 상태를 대조했나요?':'조명 작업이 끝나고 POWER가 꺼졌나요?');
});
open('M1 M2',`
dm3|DM3 전원 · 화면|믹서에서 입력과 출력을 조정합니다.|스피커로 듣기 전에 음량을 확인합니다.|믹서 화면이 켜지고 음량이 낮은가요?
speaker|모니터 스피커 전원|작업 중 소리를 직접 듣습니다.|믹서 출력 음량을 낮게 유지합니다.|사용할 스피커에 전원이 들어왔나요?
`);
close('M1 M2',`
speaker|모니터 스피커 전원|종료할 때 큰 소리가 나지 않게 합니다.|믹서 음량과 스피커 전원을 함께 확인합니다.|소리가 멈추고 사용한 스피커가 꺼졌나요?
dm3|DM3 전원 · 화면|음향 처리를 마칩니다.|믹서 종료 전에 출력 음량을 낮춥니다.|믹서 화면이 꺼졌나요?
`);
open('M2',`
entry|조정실 · 녹음 부스|진행 중인 녹음을 보호합니다.|조정실에서 부스 장비에 전원을 공급합니다.|두 공간과 다른 사용자 작업 상태를 확인했나요?
rack|DSP-88S 왼쪽 POWER|부스 탁자 장치에도 전원을 공급합니다.|부스 TV는 별도로 켭니다.|POWER가 ON이고 시동이 시작됐나요?
mac|Mac Studio 전원|녹음 프로그램을 실행할 준비를 합니다.|랙 시동 후 개별 장비보다 Mac이 먼저입니다.|Mac 바탕화면이 보이나요?
api|프리앰프 전원|마이크의 작은 신호를 키웁니다.|배정된 입력 설정을 유지합니다.|이번에 사용할 프리앰프 표시등이 켜졌나요?
motu|MOTU 전원 · 입력 화면|녹음 입력을 컴퓨터에 전달합니다.|부스 마이크 시험 때 입력 막대를 봅니다.|화면에 배정된 입력이 보이나요?
tv|부스 TV 전원|부스 안에서 화면을 확인합니다.|탁자 장치와 달리 TV 전원은 별도입니다.|부스 TV에 화면이 보이나요?
input|부스 마이크 · 헤드폰|실제 목소리가 입력되는지 봅니다.|헤드폰 소리와 MOTU 입력을 함께 확인합니다.|말할 때 소리가 들리고 입력 막대가 움직이나요?
logic|트랙 R · 녹음|원하는 트랙에 목소리를 남깁니다.|R은 녹음 대기이며 실제 녹음은 따로 시작합니다.|시험 녹음에 파형이 생기고 말소리가 들리나요?
obs|PTZ · ATEM · OBS|영상과 녹음 파일을 함께 준비합니다.|PTZ로 구도를 잡고 ATEM으로 출력 장면을 고릅니다.|OBS에 선택한 장면이 보이고 Logic 녹음도 되나요?
`);
close('M2',`
stop|Logic · OBS 기록 상태|녹음과 영상 기록을 각각 마칩니다.|한 프로그램을 멈춰도 다른 기록은 계속될 수 있습니다.|사용한 프로그램마다 기록이 멈췄나요?
save|프로젝트 · 외부 음원|녹음과 편집 자료를 함께 보관합니다.|프로젝트가 참조하는 외부 파일도 복사합니다.|사본에서 음원과 영상의 소리가 들리나요?
tv|부스 TV 전원|부스 화면을 따로 끕니다.|탁자 장치는 랙과 함께 꺼집니다.|TV 화면이 꺼지고 탁자 장치는 그대로인가요?
motu|MOTU 전원|오디오 입력과 재생을 마칩니다.|녹음과 재생을 모두 멈춘 후 종료합니다.|MOTU 화면이 꺼졌나요?
api|프리앰프 전원|사용한 마이크 입력을 정리합니다.|신호를 기록하는 동안 전원을 유지합니다.|이번에 켠 프리앰프가 꺼졌나요?
rack|DSP-88S 왼쪽 POWER|부스 탁자 장치의 공급 전원을 정리합니다.|Mac 종료 후 랙을 끕니다.|POWER가 OFF이고 탁자 장치가 꺼졌나요?
finish|부스 TV · 랙 표시|두 공간의 전원을 따로 확인합니다.|랙이 꺼져도 부스 TV는 별도로 봅니다.|랙과 TV가 모두 꺼졌나요?
`);
open('M3',`
entry|예약표 · 편집 자리|다른 사용자의 작업을 보호합니다.|내보내기 도중에는 컴퓨터를 유지합니다.|현재 자리에 진행 중인 편집 작업이 없나요?
screen|모니터 입력|Mac에서 보내는 화면을 받습니다.|입력 선택과 Mac 전원을 따로 봅니다.|Mac에 연결된 입력이 선택됐나요?
mac|Mac 본체 표시등|절전 상태와 전원 종료를 구분합니다.|흰 불이 켜져 있으면 키보드나 마우스로 깨웁니다.|모니터에 로그인 화면이나 바탕화면이 보이나요?
input|키보드 · 마우스|편집 전 조작 상태를 확인합니다.|입력한 결과를 모니터에서 확인합니다.|키 입력과 포인터 이동이 모두 되나요?
copy|작업 폴더 · 사본|편집 중 원본을 보호합니다.|프로젝트와 참조 자료를 함께 복사합니다.|사본이 열리고 자료 누락이 없나요?
`);
close('M3',`
save|프로젝트 · 결과 파일|편집 내용과 재생본을 남깁니다.|편집 저장과 영상 내보내기를 각각 마칩니다.|내보내기가 끝나고 결과 파일이 열리나요?
image|영상 첫 장면 · 끝 장면|빠지거나 잘린 장면을 찾습니다.|편집 화면 대신 내보낸 파일을 재생합니다.|처음과 끝의 화면이 의도한 장면인가요?
sound|결과 파일 음성|빠진 소리가 있는지 봅니다.|영상 재생과 음성 출력을 따로 확인합니다.|결과 파일에서 원하는 소리가 들리나요?
eject|Finder 추출|복사 중인 파일을 보호합니다.|사용 중 표시가 있으면 연결을 유지합니다.|Finder에서 추출이 완료됐나요?
logout|사용한 개인 계정|다음 사용자의 계정과 분리합니다.|작업 저장과 장치 추출 후 로그아웃합니다.|이번에 쓴 개인 계정이 로그아웃됐나요?
screen|편집 모니터 전원|마지막 사용 후 화면을 정리합니다.|Mac 종료 여부를 먼저 확인합니다.|모니터 전원이 꺼졌나요?
finish|Mac · 모니터|편집 자리 마감을 확인합니다.|본체와 모니터의 전원을 각각 봅니다.|마감한 자리의 두 기기가 모두 꺼졌나요?
`);
close('M2 M3',`
mac|Apple 메뉴 · 시스템 종료|열려 있는 작업을 보호합니다.|전원 정리 전에 운영체제 종료를 기다립니다.|Mac 본체 표시가 꺼졌나요?
`);
for(const room of solo.split(' ')){
  const id=room==='M4'?'시설 E-1':'시설 E-2';
  add(room,'open','entry',id+' 출입문','예약한 개인실을 확인합니다.','개인실마다 전원과 녹화 상태가 독립적입니다.',id+' 예약이 맞고 녹화·송출 중인 사람이 없나요?');
}
open(solo,`
rack|DSP-88S POWER|개인실 장비에 전원을 공급합니다.|랙 하단 컴퓨터는 별도로 켭니다.|POWER가 ON이고 순차 점등이 시작됐나요?
pc|본체 중앙 전원 버튼|OBS를 실행할 준비를 합니다.|랙에서 전원을 공급해도 PC는 따로 시동합니다.|Windows 화면이 보이나요?
camera|PTZ 조작기|카메라 구도를 맞춥니다.|조작한 카메라와 OBS 장면을 대조합니다.|OBS에서 지정한 구도가 보이나요?
mic|인터페이스 입력 · 음량 막대|목소리가 녹화 프로그램에 들어가는지 봅니다.|마이크 입력과 OBS 음량을 함께 확인합니다.|말할 때 양쪽 막대가 모두 움직이나요?
light|왼쪽 밝기 · 오른쪽 색온도|인물의 밝기와 색을 맞춥니다.|조명 조정 결과를 카메라 영상에서 봅니다.|얼굴이 지나치게 밝거나 어둡지 않나요?
scene|카메라 필터|배경 원단을 합성 영상으로 바꿉니다.|실제 원단 색과 OBS 필터를 맞춥니다.|합성 시 원단 색 필터 하나만 켜졌나요?
`);
open('M2 M4 M5',`
ready|전압 · START 표시등|지정 장비에 전원이 공급됐는지 봅니다.|START는 표시등입니다. 시동이 끝나면 컴퓨터를 켭니다.|전압이 보이고 순차 점등이 끝났나요?
`);
open('M1 M4 M5',`
test|OBS 녹화 · 저장 폴더|녹화 결과를 짧게 검증합니다.|카메라와 마이크 입력을 저장 파일로 확인합니다.|시험 파일에 영상과 말소리가 모두 있나요?
`);
close(solo,`
stop|OBS 기록 시간|녹화와 송출을 마칩니다.|파일 복사 전에 저장이 끝나야 합니다.|녹화 시간이 멈추고 송출이 종료됐나요?
save|녹화 사본|개인 촬영본의 누락을 찾습니다.|저장 폴더에서 복사한 파일을 재생합니다.|첫 장면과 마지막 장면, 목소리가 정상인가요?
screen|배경 원단 · 조명|다음 촬영을 위해 원단을 정리합니다.|조명 전원은 랙에서 함께 정리합니다.|원단이 제자리에서 멈췄나요?
ptz-wait|카메라 STATUS|카메라의 상태 변화가 끝나길 기다립니다.|점멸이 멎을 때까지 랙 전원을 유지합니다.|STATUS 점멸이 멎었나요?
rack|DSP-88S POWER|개인실 연동 장비를 함께 끕니다.|PC 종료와 카메라 표시를 먼저 확인합니다.|랙 POWER가 OFF인가요?
finish|PC · 랙 표시|방 전체 종료 상태를 봅니다.|개별 전원 스위치는 그대로 둡니다.|본체와 랙의 종료를 모두 확인했나요?
`);
close('M1 M4 M5 LED ACT',`
pc|Windows 시스템 종료|저장 중인 파일을 보호합니다.|본체 전원을 정리하기 전에 운영체제를 종료합니다.|Windows 종료 후 본체까지 꺼졌나요?
`);
open('LED',`
entry|예약표 · 상영 상태|진행 중인 상영을 보호합니다.|영상 출력과 음향 사용을 각각 봅니다.|다른 상영이 없고 음량이 낮은가요?
audio|음향 콘솔 전원|스피커에 보낼 소리를 조절합니다.|운영 PC 재생음과 좌우 출력을 따로 점검합니다.|콘솔이 켜지고 입력·출력 음량이 낮은가요?
pc|이동대 PC 전원|영상 파일이나 디스크를 재생합니다.|PC가 재생한 영상을 LED 콘솔에서 받습니다.|운영 PC에 Windows 화면이 보이나요?
signage|사이니지 콘솔 · 지정 입력|상영할 영상 신호를 선택합니다.|운영 PC → LED 콘솔 → LED 월 순으로 화면을 봅니다.|콘솔이 켜지고 지정 입력이 맞나요?
source|광학 드라이브 · MakeMKV|올바른 디스크인지 확인합니다.|MakeMKV에서 읽은 뒤 VLC로 재생합니다.|지정한 디스크의 제목 목록이 보이나요?
play|VLC 재생 화면|선택한 자료가 재생되는지 봅니다.|PC에서 먼저 확인한 뒤 LED 월을 확인합니다.|운영 PC에서 영상이 움직이나요?
image|LED 월|최종 상영 화면을 검증합니다.|PC 영상과 LED 월의 네 모서리를 비교합니다.|지정 영상 전체가 잘림 없이 보이나요?
sound|좌우 스피커|영상과 함께 들리는 소리를 검증합니다.|음향 콘솔 출력을 각 스피커에서 확인합니다.|낮은 음량에서 양쪽 소리가 모두 들리나요?
`);
close('LED',`
stop|재생 정지 · 음량|상영과 음향 출력을 정리합니다.|재생을 멈춰야 사용한 매체를 꺼낼 수 있습니다.|영상이 정지하고 음량이 낮아졌나요?
disc|광학 드라이브|상영 자료를 회수합니다.|재생 종료 후 드라이브에서 디스크를 꺼냅니다.|사용한 디스크를 회수했나요?
signage|사이니지 콘솔 전원|영상 전달을 마칩니다.|PC와 콘솔 전원은 각각 확인합니다.|LED 콘솔의 종료를 확인했나요?
audio|음향 콘솔 전원|음향 출력을 마칩니다.|좌우 스피커 전원은 별도로 확인합니다.|소리가 멈추고 음향 콘솔이 꺼졌나요?
finish|상영 화면 · 이동대 · 음향|누락된 전원이 있는지 봅니다.|영상 장비와 양쪽 음향 장비를 따로 봅니다.|화면·PC·두 콘솔·좌우 스피커가 종료됐나요?
`);
for(const [id,side] of [['left','왼쪽'],['right','오른쪽']]){
  const part=side+' 스피커 전원',link='두 스피커의 전원은 따로 확인합니다.';
  add('LED','open',id,part,side+' 소리를 준비합니다.',link,side+' 전원이 켜졌나요? EON710은 녹색 표시입니다.');
  add('LED','close',id,part,side+' 출력을 종료합니다.',link,side+' 전원이 꺼졌나요? EON710은 빨간 표시가 남습니다.');
}
open('ACT',`
entry|예약표 · 하단 전원 두 대|진행 중인 공연을 보호합니다.|한 대만 켜져 있다면 원인을 먼저 확인합니다.|다른 공연과 기존 전원 상태를 확인했나요?
lower|맨 아래 SEQUENCE|첫 순차전원기를 시동합니다.|시동을 마치면 바로 위 장치로 이동합니다.|맨 아래 지정 채널이 켜졌나요?
upper|바로 위 SEQUENCE|두 번째 순차전원기를 시동합니다.|아래쪽 시동을 마쳐야 위쪽을 켭니다.|위쪽 표시창에서 시동이 시작됐나요?
ready|LCD 두 곳 · 콘솔 화면|음향과 조명 장비의 시동을 봅니다.|WING은 음향, LS1은 조명을 담당합니다.|두 표시창과 두 콘솔을 각각 확인했나요?
conditioner|PG-2 POWER · 계기|공급 전원 상태를 점검합니다.|개별 장비를 쓰기 전에 경고를 확인합니다.|전면 계기에 경고가 없나요?
s32|S32 전원 · 연결 표시|무대 음향 장치의 연결을 점검합니다.|WING에서 받을 음향 신호를 준비합니다.|앞쪽 선이 그대로이고 연결 상태가 정상인가요?
rd|R/D 지정 로커|이번에 쓸 구역만 준비합니다.|회로 번호와 사용 구역을 먼저 대조합니다.|지정 로커 위 빨간 표시가 켜졌나요?
dmc|상영 제어|상영 장치를 구분합니다.|배치된 장비와 조작부를 확인합니다.|선택한 조작부가 맞나요?
cd|VCD-M6000 POWER|재생할 음원을 준비합니다.|선택한 음원을 음향 출력 전에 확인합니다.|LCD 소스와 조그 점등을 확인했나요?
receiver|DWR-102 POWER · LCD|무선 마이크의 신호를 받습니다.|마이크 번호와 배정 채널을 대조합니다.|녹색 링과 LCD 두 곳이 켜졌나요?
pc|운영 PC 본체|공연 자료를 사용할 준비를 합니다.|파워랙을 켠 뒤 PC를 별도로 시작합니다.|바탕화면이 보이나요?
sound|WING 입력 · MAIN|관객이 듣는 소리를 점검합니다.|마이크, 믹서 입력, MAIN, 객석 순으로 봅니다.|두 미터가 움직이고 객석에서 들리나요?
light|LS1 페이지 · 재생 번호|공연 구역에 맞는 빛을 확인합니다.|콘솔 설정과 실제 조명 위치를 대조합니다.|지정 구역의 위치와 밝기가 맞나요?
screen|승강 조작부 · HDMI|상영 장비와 영상을 준비합니다.|승강 상태와 HDMI 화면·음향을 구분합니다.|이동 범위가 비었고 화면과 소리가 정상인가요?
`);
close('ACT',`
stop|재생 · 녹화 · 음량|공연 기록과 출력을 마칩니다.|재생과 녹화는 각각 중지합니다.|기록과 재생이 멈추고 음량이 낮아졌나요?
save|기록 사본|공연 자료를 보관합니다.|저장 후 복사한 파일을 확인합니다.|녹화했다면 사본이 열리나요?
return|마이크 · 악기 · 케이블|대여품 누락을 막습니다.|사용한 앰프와 연결 선도 함께 대조합니다.|대여 목록과 반납 수량이 맞나요?
projector|프로젝터 종료|수납 전에 정상 종료합니다.|냉각이 끝날 때까지 랙 전원을 유지합니다.|상영에 쓴 프로젝터가 종료 절차에 들어갔나요?
cool|프로젝터 냉각 상태|수납할 수 있는 상태인지 봅니다.|냉각이 끝나야 승강 장치를 수납합니다.|사용한 프로젝터의 냉각이 끝났나요?
store|프로젝터 · 스크린|두 장치를 원위치에 둡니다.|냉각 후 각 승강 대상을 확인합니다.|사용한 장치가 완전히 올라가 멈췄나요?
receiver|마이크 · 수신기|무선 음향 사용을 마칩니다.|송신기와 수신기를 각각 확인합니다.|마이크와 DWR-102가 모두 꺼졌나요?
cd|디스크 · POWER|재생 매체를 회수합니다.|재생 정지와 매체 회수가 먼저입니다.|디스크를 회수하고 본체가 꺼졌나요?
rd|R/D 지정 로커|사용한 회로만 정리합니다.|다른 구역의 스위치는 유지합니다.|사용한 로커 위 표시가 꺼졌나요?
conditioner|PG-2 POWER|이번에 사용한 전원만 정리합니다.|상시 전원과 차단기는 그대로 둡니다.|조작한 POWER만 꺼졌나요?
upper|바로 위 SEQUENCE|개별 장비의 공급을 정리합니다.|위쪽 개별 전원을 모두 정리한 뒤 진행합니다.|위쪽 순차전원기가 종료됐나요?
lower|맨 아래 SEQUENCE|마지막 공급 전원을 정리합니다.|위쪽 순차전원기를 먼저 종료합니다.|맨 아래 장치의 종료를 확인했나요?
finish|PSQ-100 표시창 두 곳|다음 공연 준비에 필요한 상태를 남깁니다.|두 장치의 채널 상태를 각각 봅니다.|유지한 전원과 점검 항목을 기록했나요?
`);
for(let i=1;i<=5;i++){
  const id='dmx-'+(6-i),part='아래에서 '+i+'번째 분배기';
  add('ACT','open',id,part,'조명 제어 신호를 나누어 보냅니다.','LS1의 조명 제어와 실제 점등은 별도로 확인합니다.',part+'에 붉은 표시가 보이나요?');
  add('ACT','close',id,part,'사용한 조명 분배기를 정리합니다.','시동과 반대로 위에서 아래로 확인합니다.',part+'가 위쪽 OFF인가요?');
}
open('LED-file',`
pc|이동대 PC 전원|상영 파일을 재생합니다.|PC가 재생한 영상을 LED 콘솔에서 받습니다.|운영 PC에 Windows 화면이 보이나요?
source|운영 PC · 파일 경로|상영할 자료를 선택합니다.|지정 폴더의 파일과 상영 순서를 대조합니다.|파일명과 첫 장면이 맞나요?
play|운영 PC · 재생 화면|선택한 영상의 재생 상태를 봅니다.|PC에서 먼저 확인한 뒤 LED 월을 확인합니다.|영상과 소리가 함께 재생되나요?
`);
close('LED-file',`
stop|재생 정지 · 음량|영상과 소리를 멈춥니다.|재생 중인 파일을 닫기 전에 정지합니다.|영상이 정지하고 음량이 낮아졌나요?
disc|운영 PC · 파일 경로|상영 원본을 보존합니다.|재생 창을 닫고 외장 저장 장치를 사용한 경우에만 분리합니다.|원본이 지정 경로에 있고 재생 창을 닫았나요?
`);
root.StudioLessons=(room,step,mode)=>{
  const suffix='/'+mode+'/'+(step?.id||step);
  if (room==='LED' && step?.media==='file' && notes['LED-file'+suffix]) return notes['LED-file'+suffix];
  return notes[room+suffix]||null;
};
})(typeof window==='object'?window:globalThis);


;


(() => {
  'use strict';
  const parser = new DOMParser(), writer = new XMLSerializer();
  const cached = new Map(), references = new Map();
  const parse = s => parser.parseFromString(s,'image/svg+xml');
  function reference(asset, prefix) {
    const path = asset.views.find(v=>v.path.startsWith('assets/'+prefix))?.path;
    if(!path) return null;
    if(!references.has(path)) {
      const uri=window.StudioSceneTextures?.[path];
      if(!uri) return null;
      references.set(path,parse(new TextDecoder().decode(Uint8Array.from(atob(uri.split(',')[1]),c=>c.charCodeAt(0)))));
    }
    return references.get(path);
  }
  const models = new Set([
    'behringer-s32','led-console-visible','led-pc-visible','jbl-eon710','helvia-psq-100','dk-media-dsp-88s',
    'motu-828-usb-c','apple-mac-studio','api-3124v','midi3-monitor-observed',
    'canon-cr-n100','canon-rc-ip100','blackmagic-atem-1me-constellation-4k','plthink-luxpad-k63h',
    'midi45-eds-rack-pc-visible','behringer-wing','lightshark-ls1','black-lion-audio-pg-2-type-f',
    'panasonic-ag-cx10','steinberg-ur22c','dlogixs-dwr-102','led-wall-observed','yamaha-dm3','midi2-booth-tv-observed'
  ]);
  function config(input,id,state,key) {
    if(!input?.source || !state?.devices || !models.has(id)) return input;
    const asset=window.StudioSceneData?.assets[id];
    if(!asset || input.path!==asset.primary) return input;
    const route=Array.isArray(key)?key.join('/'):key;
    const group=state.devices.filter(d=>d.route===route);
    const outputVerified=id==='blackmagic-atem-1me-constellation-4k'&&state.room==='M2'&&
      state.devices.some(x=>x.id==='rack'&&x.on)&&state.devices.some(x=>x.id==='mac'&&x.on)&&
      state.steps.some(t=>t.id==='obs'&&t.done&&!t.skipped);
    const d=group.find(x=>x.kind!=='status'||x.source)||(id==='led-wall-observed' && group.find(x=>x.id==='playback'))||
      (outputVerified&&{id:'monitor-output',on:true});
    if(!d && id==='behringer-s32') {
      const checked=state.room==='ACT'&&state.steps.some(t=>t.id==='s32'&&t.done)&&state.devices.some(t=>t.id==='conditioner'&&t.on);
      return checked?{...input,source:input.source.replace(/(<circle id="power-illumination"[^>]*opacity=")0"/,(_,head)=>head+'1"' )}:input;
    }
    if(!d) return input;
    const ready=state.mode==='close'||state.steps.some(t=>t.id==='ready'&&t.done&&!t.skipped);
    const supplied=!!(d.on||d.pending);
    const side=id==='jbl-eon710'&&group.find(x=>x.id===state.speakerSide);
    const on=id==='jbl-eon710'?(side?side.on:group.every(x=>x.on)):!!d.on&&(!d.source||ready);
    const playing=state.devices.some(x=>x.id==='edit'&&x.on);
    const usb=id==='steinberg-ur22c'&&on&&state.devices.some(x=>x.id==='pc'&&x.on)&&
      (state.mode==='close'||state.steps.some(t=>t.id==='mic'&&t.done&&!t.skipped));
    const k=[id,d.id,+supplied,+on,+ready,+playing,+usb].join(':');
    const old=cached.get(k);
    if(old?.original===input.source) return {...input,...old.patch};
    const doc=parse(input.source);
    if(doc.querySelector('parsererror')) return input;
    const get=n=>doc.getElementById(n);
    const attr=(n,a,v)=>get(n)?.setAttribute(a,String(v));
    const fill=(n,c)=>attr(n,'fill',c);
    const opacity=(n,v)=>attr(n,'opacity',v?1:0);
    const patch={};

    function copy(prefix,layer,parent) {
      const source=reference(asset,prefix), el=source?.getElementById(layer), dest=get(parent);
      if(!el||!dest||get(layer)||source.documentElement.getAttribute('viewBox')!==doc.documentElement.getAttribute('viewBox')) return;
      const clone=doc.importNode(el,true);
      clone.setAttribute('pointer-events','none');
      dest.append(clone);
    }
    switch(id) {
      case 'led-console-visible': {
        if(on) copy('9509','console-lcd-observed-colors','console-lcd');
        const button='console-power-switch', node=get(button);
        if(node && !input.controls.some(c=>c.id===button)){
          node.removeAttribute('data-artwork-passive');
          for(const child of node.querySelectorAll('[data-artwork-passive]')) child.removeAttribute('data-artwork-passive');
          attr(button,'data-button','true');attr(button,'data-button-action','momentary');
          attr(button,'aria-label','LED 콘솔 전원');
          patch.controls=[...input.controls,{id:button,kind:'button',targetId:'console-rocker-face',label:'LED 콘솔 전원'}];
        }
        break;
      }
      case 'led-pc-visible':
        attr('m60-power-light-example','data-selector-initial',Number(on));
        opacity('m60-power-on-light',on); break;
      case 'jbl-eon710':
        if(on)fill('lower-lens','#5b9b4f');
        break;
      case 'helvia-psq-100':
        if(on){
          const panel=d.id==='upper'?'e089':'62d5';
          for(const layer of ['observed-lit-lcd','observed-home-graphic']) copy(panel,layer,'displays');
          if(ready) {
            for(const layer of ['observed-pause-roundel','observed-pause-glyph'])copy(panel,layer,'displays');
            for(let r=1;r<=2;r++)for(let c=1;c<=4;c++)copy(panel,'channel-'+r+'-'+c+'-lcd-outline','displays');
          }
        } break;
      case 'dk-media-dsp-88s':
        if(on)copy('5750','meter-red-observed','displays');
        if(on&&ready)for(let i=1;i<=8;i++)fill('channel-'+i+'-illumination','#b4d669');
        break;
      case 'panasonic-ag-cx10': {


        const ref=reference(asset,'2631'),base=get('ag-cx10-left');
        if(ref&&base){
          attr('ag-cx10-left','transform','translate(7 0) scale(0.929) translate(-99 -30)');
          const defs=doc.createElementNS('http://www.w3.org/2000/svg','defs');
          for(const layer of ['cx10-lcd-glass','cx10-lcd-field'])defs.append(doc.importNode(ref.getElementById(layer),true));
          doc.documentElement.prepend(defs);
          for(const layer of ['lcd-swivel-joint','lcd-open-monitor'])base.append(doc.importNode(ref.getElementById(layer),true));
          get('lcd-osd')?.remove(); // no field timestamp or shooting parameters
          opacity('lcd-output',on);
        }
        break;
      }
      case 'steinberg-ur22c':

        if(usb){
          const sample=reference(asset,'217c')?.getElementById('front--usb-ready-emission');
          if(sample){
            fill('indicator-lens-4','#414546');
            get('indicator-4').append(doc.importNode(sample,true));
          }
        }else fill('indicator-lens-4','#414546');
        break;
      case 'motu-828-usb-c':
        if(on)copy('65b5','photo-lcd-bg','displays');break;
      case 'apple-mac-studio':
        fill('status-lens','#333638');
        if(on)copy('a112','status-white-face','indicators');break;
      case 'api-3124v':
        attr('power-switch','data-control-light','power-led-illumination');
        opacity('power-led-illumination',on);break;
      case 'midi3-monitor-observed':
        if(on){
          fill('monitor-screen-plane','#454f5c');
          if(playing)copy('d2da','monitor-display-observed','midi3-monitor');
        }break;
      case 'canon-cr-n100':
        if(on)fill('power-light-face','#43815B');break;
      case 'canon-rc-ip100':
        opacity('power-led-state',on);break;
      case 'blackmagic-atem-1me-constellation-4k':
        if(on)copy('aa4b','shared-photo-lcd-base','displays');break;
      case 'plthink-luxpad-k63h':
        if(!on){
          attr('dim-touch','data-selector-initial',0);
          for(const level of ['000','029','079','100'])opacity('panel-level-l'+level,level==='000');
        }break;
      case 'midi45-eds-rack-pc-visible':
        if(on)copy('5620','pc-photo-blue-power-lens','pc-front-controls');break;
      case 'behringer-wing':
        if(supplied)fill('touchscreen-active-area','#263549');
        if(on)for(const lamp of reference(asset,'7b3c')?.querySelectorAll('[id$="-backlight"][opacity="1"]')||[])opacity(lamp.id,true);
        if(on)for(const el of doc.querySelectorAll('[id^="strip-"][id$="-glass"]')){
          const ref=reference(asset,'7b3c')?.getElementById(el.id)?.getAttribute('fill');
          if(ref)fill(el.id,ref);
        }break;
      case 'lightshark-ls1':
        opacity('screen-content',false);
        if(supplied)copy('3d38','field-screen-content','screen');
        if(on)for(const cap of reference(asset,'3d38')?.querySelectorAll('[data-button][data-state]:not([data-state="off"])')||[]){
          const color=cap.getAttribute('data-state');
          attr(cap.id,'data-state',color);
          for(const lamp of get(cap.id)?.querySelectorAll('[data-led]')||[])opacity(lamp.id,lamp.getAttribute('data-led')===color);
        }
        break;
      case 'black-lion-audio-pg-2-type-f':
        opacity('clean-power-on-illumination',on);break;
      case 'dlogixs-dwr-102':

        for(const i of [1,2]){
          const layer='channel-'+i+'-photo-content';
          for(const child of Array.from(get(layer)?.children||[])) if(child.id!=='channel-'+i+'-lcd-background')child.remove();
        }break;

      case 'led-wall-observed':
        if(on)fill('screen-visible-plane','#77838d');break;
      case 'yamaha-dm3':
        fill('touchscreen-glass',on?'#616e7a':'#24282d');break;
      case 'midi2-booth-tv-observed':
        if(!on)fill('inner-bezel-top-and-sides','#25292b');break;
    }
    patch.source=writer.serializeToString(doc.documentElement);
    cached.set(k,{original:input.source,patch});
    return {...input,...patch};
  }
  window.StudioLights=Object.freeze({config});
})();



;


(() => {
  'use strict';
  const T=THREE, v=(x,y,z)=>new T.Vector3(x,y,z);
  const records=new WeakMap();
  const meshMaterial=color=>new T.MeshStandardMaterial({color,metalness:.14,roughness:.53});
  const luminous=color=>new T.MeshBasicMaterial({color,toneMapped:false});
  function plateLabel(label,bg,fg,ratio=2) {
    const c=document.createElement('canvas');
    c.width=384;c.height=Math.round(384/ratio);
    const g=c.getContext('2d');g.fillStyle=bg;g.fillRect(0,0,c.width,c.height);
    g.fillStyle=fg;g.font='bold '+Math.min(c.height*.75,530/label.length)+'px Arial';
    g.textAlign='center';g.textBaseline='middle';g.fillText(label,c.width*.5,c.height*.55,c.width*.91);
    const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;
    return new T.MeshBasicMaterial({map,toneMapped:false});
  }
  function mount(setup){
    const body=setup.solids[0];body.updateMatrix();
    const group=new T.Group();group.name='power-indications';
    group.matrix.copy(body.matrix).invert();group.matrixAutoUpdate=false;
    body.add(group);
    function add(name,geo,material,x,y,z,owner=group){
      const mesh=new T.Mesh(geo,material.isMaterial?material:meshMaterial(material));
      mesh.name=name;mesh.position.set(x,y,z);owner.add(mesh);return mesh;
    }
    const block=(name,x,y,z,w,h,d,mat,owner)=>add(name,new T.BoxGeometry(w,h,d),mat,x,y,z,owner);
    function turned(profile){
      const geo=new T.BufferGeometry(),vertices=[],indices=[],n=56;
      for(let row=0;row<profile.length;row++){
        const [r,z]=profile[row];
        for(let i=0;i<n;i++){
          const a=i*2*Math.PI/n;
          vertices.push(v(r*Math.cos(a),r*Math.sin(a),z));
          const p=(row-1)*n+i,q=(row-1)*n+(i+1)%n;
          if(row)indices.push(p,p+n,q+n,p,q+n,q);
        }
      }
      geo.setFromPoints(vertices);geo.setIndex(indices);geo.computeVertexNormals();
      return geo;
    }
    const disc=(name,x,y,z,r,mat)=>add(name,turned([[0,0],[r,0]]),mat,x,y,z);
    const torus=(name,x,y,z,r,t,mat)=>add(name,turned(Array.from({length:11},(_,i)=>
      [r-t*Math.cos(i*Math.PI/10),t*Math.sin(i*Math.PI/10)])),mat,x,y,z);
    function driver(x,y,z,r){
      disc('driver',x,y,z,r,0x15191f);
      torus('driver-trim',x,y,z+.0004,r*.963,r*.028,0x44505e);
      torus('rubber-surround',x,y,z+.0006,r*.81,r*.095,0x282d34);
      const cap=add('dust-cap',turned(Array.from({length:9},(_,i)=>[r*.32*Math.sin(i*Math.PI/16),r*.32*Math.cos(i*Math.PI/16)])),0x262c32,x,y,z+.001);
      cap.scale.z=.31;
    }
    return {group,block,disc,torus,driver,add};
  }
  function attach(setup){
    const {s,solids}=setup, id=s.asset;
    const switching=(part,on,off=part.material)=>{
      part.userData.studioEmission=id;
      return active=>{part.material=active?on:off};
    };

    if(['midi2-booth-tv-observed','led-wall-observed','midi3-monitor-observed'].includes(id)){
      const screen=solids[1];
      const active=id==='led-wall-observed'?0x77838d:id==='midi3-monitor-observed'?0x454f5c:0xb6bbb9;
      return switching(screen,luminous(active),meshMaterial(0x10171b));
    }
    if(id==='plthink-luxpad-k63h'){
      const panel=solids[1], off=meshMaterial(0x777774), lit=luminous(0xf7f3e9);
      panel.userData.studioEmission=id;
      const colours=[new T.Color(0xffe0b6),new T.Color(0xf7f3e9),new T.Color(0xf6f8f6)];
      return (on,values)=>{
        const level=[0,.29,.79,1][values?.['dim-touch']]??1;
        panel.material=on&&level?lit:off;
        lit.color.copy(colours[values?.['cct-touch']]||colours[1]).multiplyScalar(.25+.75*level);
      };
    }
    const {group,block,disc,torus,driver,add}=mount(setup);
    if(id==='jbl-eon710'){

      block('JBL',0,-.214,.1981,.034,.028,.001,plateLabel('JBL','#363638','#f9f8f1',1.24));
      block('lower-lens-rim',0,-.354,.1663,.032,.008,.002,0x0c1013);
      return switching(block('lower-lens',0,-.354,.1675,.0276,.005,.001,0x173024),luminous(0x5b9b4f));
    }
    if(id==='jbl-305p-mkii'){

      driver(0,-.055,.1278,.0865);
      disc('tweeter',0,.105,.1278,.020,0x12151b);
      torus('tweeter-rim',0,.105,.128,.0185,.00115,0x56626b);
      block('badge',0,.051,.128,.027,.031,.002,0xa7adb0);
      block('JBL',0,.054,.1292,.025,.016,.0007,plateLabel('JBL','#b5bbbe','#252729',1.58));
      block('professional',0,.041,.1292,.024,.005,.0007,plateLabel('PROFESSIONAL','#383b40','#faf9f1',5.5));
      return switching(block('jbl-power-emission',0,.046,.1297,.024,.00145,.0006,0x22272e),luminous(0xe7eff8));
    }
    if(id==='neumann-kh-120-ii'){

      driver(0,-.0605,.1438,.096);
      disc('hf-guard',0,.115,.144,.024,0x161b23);
      torus('hf-rim',0,.115,.144,.022,.0015,0x454d57);
      const mark=block('logo-white-face',-.111,.028,.134,.017,.017,.002,0x525965);
      mark.rotation.z=Math.PI/4;
      block('N-left',-.114,.028,.1354,.0009,.007,.0005,0x191e22);
      block('N-right',-.108,.028,.1354,.0009,.007,.0005,0x191e22);
      block('N-diagonal',-.111,.028,.1354,.0009,.009,.0005,0x191e22).rotation.z=.73;
      return switching(mark,luminous(0xffffff));
    }
    if(id==='apple-mac-studio'){


      const bounds=mesh=>{
        if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
        mesh.updateMatrix();return mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrix);
      };
      const front=bounds(solids[1]),ports=bounds(solids[2]);
      const x=(front.max.x-front.min.x)*(755-454)/904,y=(ports.min.y+ports.max.y)/2;
      disc('status-lens',x,y,front.max.z+.00038,.00204,0x20252b);
      return switching(disc('status-white-face',x,y,front.max.z+.00053,.00163,0x32363c),luminous(0xffffff));
    }
    if(id==='canon-cr-n100'){

      for(const sign of [-1,1]){
        const x=sign*.0204;
        const base=block(sign<0?'power-light':'status-light',x,-.071,.1005,.0062,.00385,.00145,0x181d20);
        base.rotation.y=.23*sign;
        const label=block(sign<0?'power-legend':'status-legend',x,-.066,.1005,.014,.0039,.0006,
          plateLabel(sign<0?'POWER':'STATUS','#303b46','#c1c8c8',3.6));
        label.rotation.y=.23*sign;
      }
      const light=block('power-light-face',-.0204,-.071,.1015,.0042,.00242,.00056,0x24382b);
      light.rotation.y=-.23;
      return switching(light,luminous(0x43815b));
    }
    if(id==='panasonic-ag-cx10'){


      const swivel=new T.Group();
      swivel.position.set(-.122,-.016,.045);swivel.rotation.y=-.95;group.add(swivel);
      block('lcd-swivel-joint',-.119,-.016,.045,.021,.050,.016,0x363f49);
      block('lcd-back-shell',-.0465,0,0,.093,.060,.006,0x2b333d,swivel);
      block('lcd-bezel',-.0465,0,.0031,.090,.057,.001,0x12191e,swivel);
      const screen=block('lcd-output',-.0465,0,.0038,.083,.050,.0005,0x18201c,swivel);
      return switching(screen,luminous(0x42d26a));
    }
  }
  function install(scene){
    if(records.has(scene))return;
    const list=[];
    for(const [key,setup] of scene.setups){
      if(setup.flat||!setup.solids.length||scene.layout.references[key])continue;
      const room=key.split('/')[0],asset=setup.s.asset;
      if(!['jbl-eon710','jbl-305p-mkii','neumann-kh-120-ii','apple-mac-studio','canon-cr-n100',
        'panasonic-ag-cx10','midi2-booth-tv-observed','led-wall-observed','midi3-monitor-observed',
        'plthink-luxpad-k63h'].includes(asset))continue;
      if(asset==='canon-cr-n100'&&room==='M2')continue; // no PTZ power route in the recording booth
      const set=attach(setup);
      if(set)list.push({key,room,asset,set});
    }
    records.set(scene,list);
  }
  function refresh(scene){
    const list=records.get(scene);if(!list)return;
    const here=scene.route?.[0],current=scene.tourState;
    const states=new Map();
    for(const {key,room,asset,set} of list){
      if(here&&here!==room)continue;
      if(!states.has(room))states.set(room,current?.room===room?current:scene.getStateFor?.(room));
      const state=states.get(room);if(!state)continue;
      const devices=state.devices.filter(d=>d.route===key);
      const device=devices[0];
      let on=!!device?.on;
      if(asset==='jbl-eon710'){
        const side=scene.speakerSide&&scene.route?.join('/')===key&&devices.find(d=>d.id===scene.speakerSide);
        on=side?side.on:devices.length===2&&devices.every(d=>d.on);
      }
      if(device?.source&&state.mode!=='close')on=on&&state.steps.some(t=>t.id==='ready'&&t.done&&!t.skipped);
      const values=asset==='plthink-luxpad-k63h'?scene.panelState?.(key,scene.data.assets[asset].primary)?.values:null;
      set(on,values);
    }
  }
  window.StudioEmitters=Object.freeze({install,refresh});
})();



;

window.PanelSliders={"behringer-wing":[["input-one-channel-1-fader-cap",587,0.06968,0.817549,0.018832,0.030641],["input-one-channel-2-fader-cap",587,0.096987,0.817549,0.018832,0.030641],["input-one-channel-3-fader-cap",587,0.124294,0.817549,0.018832,0.030641],["input-one-channel-4-fader-cap",587,0.151601,0.817549,0.018832,0.030641],["input-two-channel-1-fader-cap",587,0.191149,0.817549,0.018832,0.030641],["input-two-channel-2-fader-cap",587,0.218456,0.817549,0.018832,0.030641],["input-two-channel-3-fader-cap",587,0.245763,0.817549,0.018832,0.030641],["input-two-channel-4-fader-cap",587,0.27307,0.817549,0.018832,0.030641],["input-three-channel-1-fader-cap",587,0.311676,0.817549,0.018832,0.030641],["input-three-channel-2-fader-cap",587,0.338983,0.817549,0.018832,0.030641],["input-three-channel-3-fader-cap",587,0.36629,0.817549,0.018832,0.030641],["input-three-channel-4-fader-cap",587,0.393597,0.817549,0.018832,0.030641],["bus-one-channel-1-fader-cap",587,0.464218,0.817549,0.018832,0.030641],["bus-one-channel-2-fader-cap",587,0.491525,0.817549,0.018832,0.030641],["bus-one-channel-3-fader-cap",587,0.518832,0.817549,0.018832,0.030641],["bus-one-channel-4-fader-cap",587,0.546139,0.817549,0.018832,0.030641],["bus-two-channel-1-fader-cap",587,0.585687,0.817549,0.018832,0.030641],["bus-two-channel-2-fader-cap",587,0.612994,0.817549,0.018832,0.030641],["bus-two-channel-3-fader-cap",587,0.640301,0.817549,0.018832,0.030641],["bus-two-channel-4-fader-cap",587,0.667608,0.817549,0.018832,0.030641],["main-channel-1-fader-cap",530,0.879473,0.738162,0.018832,0.030641],["main-channel-2-fader-cap",530,0.90678,0.738162,0.018832,0.030641],["main-channel-3-fader-cap",530,0.934087,0.738162,0.018832,0.030641],["main-channel-4-fader-cap",530,0.961394,0.738162,0.018832,0.030641]],"lightshark-ls1":[["fader-cap-gm",488,0.082031,0.542222,0.03776,0.097778],["fader-cap-01",488,0.182292,0.542222,0.03776,0.097778],["fader-cap-02",488,0.231771,0.542222,0.03776,0.097778],["fader-cap-03",704,0.28125,0.782222,0.03776,0.097778],["fader-cap-04",704,0.330729,0.782222,0.03776,0.097778],["fader-cap-05",704,0.380208,0.782222,0.03776,0.097778],["fader-cap-06",704,0.429688,0.782222,0.03776,0.097778],["fader-cap-07",704,0.479167,0.782222,0.03776,0.097778],["fader-cap-08",704,0.528646,0.782222,0.03776,0.097778],["fader-cap-09",488,0.578125,0.542222,0.03776,0.097778],["fader-cap-10",488,0.627604,0.542222,0.03776,0.097778]],"yamaha-dm3":[["channel-1-fader-cap",556,0.138542,0.851455,0.03875,0.05513],["channel-2-fader-cap",556,0.202292,0.851455,0.03875,0.05513],["channel-3-fader-cap",556,0.265833,0.851455,0.03875,0.05513],["channel-4-fader-cap",556,0.329375,0.851455,0.03875,0.05513],["channel-5-fader-cap",556,0.393333,0.851455,0.03875,0.05513],["channel-6-fader-cap",556,0.457083,0.851455,0.03875,0.05513],["channel-7-fader-cap",556,0.520833,0.851455,0.03875,0.05513],["channel-8-fader-cap",556,0.584583,0.851455,0.03875,0.05513],["main-fader-cap",556,0.657708,0.851455,0.03875,0.05513]],"disco-240":[["channel-1-cap",191,0.172619,0.456731,0.02381,0.115385],["channel-2-cap",191,0.219048,0.456731,0.02381,0.115385],["channel-3-cap",191,0.265476,0.456731,0.02381,0.115385],["channel-4-cap",191,0.311905,0.456731,0.02381,0.115385],["channel-5-cap",191,0.375,0.456731,0.02381,0.115385],["channel-6-cap",191,0.421429,0.456731,0.02381,0.115385],["channel-7-cap",191,0.467857,0.456731,0.02381,0.115385],["channel-8-cap",191,0.515476,0.456731,0.02381,0.115385],["speed-cap",191,0.833333,0.456731,0.02381,0.115385],["cross-cap",191,0.882143,0.456731,0.02381,0.115385]],"ssl-uf8":[["channel-1-cap",290,0.195402,0.519643,0.022989,0.085714],["channel-2-cap",290,0.282759,0.519643,0.022989,0.085714],["channel-3-cap",290,0.370115,0.519643,0.022989,0.085714],["channel-4-cap",290,0.457471,0.519643,0.022989,0.085714],["channel-5-cap",290,0.544828,0.519643,0.022989,0.085714],["channel-6-cap",290,0.632184,0.519643,0.022989,0.085714],["channel-7-cap",290,0.71954,0.519643,0.022989,0.085714],["channel-8-cap",290,0.806897,0.519643,0.022989,0.085714]]};


;

"use strict";
(()=>{
const T=THREE,V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const heading=(a,b)=>new T.Quaternion().setFromAxisAngle(V(0,1,0),a).multiply(new T.Quaternion().setFromAxisAngle(V(1,0,0),-b));
const parse=raw=>Uint8Array.fromBase64?Uint8Array.fromBase64(raw):Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
const boxPoints=box=>[0,1,2,3,4,5,6,7].map(i=>V(i&1?box.min.x:box.max.x,i&2?box.min.y:box.max.y,i&4?box.min.z:box.max.z));
const key=path=>path.slice(0,3).join('/');
const signage='LED/led-cart/led-signage-console',pc='LED/led-cart/led-operation-pc',drive='LED/led-cart/external-optical-drive';
function meshFinish(o,plate,parent,spec){

  const top=spec.top,material=o.material.clone();
  const uniform={value:null},ready={value:0};
  const ax=parent.scale.x*o.scale.x/spec.w,ay=top?-parent.scale.z*o.scale.z/spec.d:parent.scale.y*o.scale.y/spec.h;
  const vertical=top?'z':'y',facing=top?'y':'z';
  material.customProgramCacheKey=()=>['raised',top,ax,ay].join('/');
  material.onBeforeCompile=s=>{
    s.uniforms.panelArt=uniform;s.uniforms.panelReady=ready;
    s.vertexShader='varying vec3 panelPoint;\n'+s.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\npanelPoint = vec3(0.5 + position.x * '+ax.toFixed(7)+',0.5 - position.'+vertical+' * '+ay.toFixed(7)+',normal.'+facing+');');
    s.fragmentShader='varying vec3 panelPoint; uniform sampler2D panelArt; uniform float panelReady;\n'+s.fragmentShader.replace('#include <opaque_fragment>',
      'if(panelReady>0.5 && panelPoint.z > 0.72) outgoingLight=mix(outgoingLight,texture2D(panelArt,panelPoint.xy).rgb,smoothstep(0.72,0.99,panelPoint.z));\n#include <opaque_fragment>');
  };
  o.material=material;
  o.onBeforeRender=()=>{uniform.value=plate.material.map;ready.value=uniform.value?1:0};
}
window.TourScene=class ProductScene extends window.TourScene{
  install(root){
    this.models=new Map();this.prototypes=new Map();this.pieces=new Map();
    this.setups=new Map();
    for(const o of [...root.children]){
      const k=o.userData.route,id=o.userData.asset_id;
      if(!id||o.isMesh||!o.children.length)continue;
      if(k===signage)window.buildSignage(o,this.layout.items[k]);
      if(k===pc||k===drive)window.buildCartDevice?.(o,this.layout.items[k]);
      this.models.set(k,o);this.prototypes.set(id,o);
    }
    super.install(root);
    this.modelLights=new Map();
    for(const [k,o] of this.models)this.prepareModel(k,o,this.layout.items[k]);
    new T.GLTFLoader().parse(window.ReferenceGLB.buffer,'',g=>{
      for(const o of g.scene.children)this.prototypes.set(o.userData.asset_id,o);
      for(const k of Object.keys(this.layout.references)){
        const [r,z,id]=k.split('/'),a=this.data.placements[z].items.find(i=>i.id===id).asset;
        const model=this.prototypes.get(a).clone(true);
        model.position.set(0,0,0);model.rotation.set(0,0,0);
        const s={...this.layout.library[a],asset:a,x:0,y:0,z:0,yaw:0};
        const face=model.children.find(c=>c.userData.is_face);
        if(face){
          face.material=new T.MeshBasicMaterial({color:0xfbfaf6,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});
          this.plates.set(k,{room:r,mesh:face,info:face.userData,standard:face.material});
          this.layout.items[k]=s;
        }
        this.models.set(k,model);this.scene.add(model);model.visible=false;
        this.prepareModel(k,model,s);
        delete this.layout.items[k];
      }
      window.StudioEmitters?.install(this);
      this.viewport.dataset.library=String(this.models.size);
      if(this.layout.references[key(this.route)]){
        this.loadFaces(this.route[0]);this.fly(this.route,true)
      }
    },()=>document.getElementById('loading').textContent='참고 장비를 열 수 없습니다.');
  }
  trackSliders(setup){
    const {model,solids,s}=setup,defs=window.PanelSliders?.[s.asset];
    if(!defs)return;
    const [, ,W,H]=this.data.assets[s.asset].viewBox;
    const scale=Math.min(s.w/W,(s.top?s.d:s.h)/H);
    setup.caps=[];
    for(const m of solids){
      if(!m.userData.is_relief||!m.material.name.endsWith("#222c38"))continue; // caps only, never move the metal rail
      const xScale=m.scale.x*model.scale.x/(W*scale),yScale=(s.top?m.scale.z*model.scale.z:-m.scale.y*model.scale.y)/(H*scale);
      const geom=m.geometry.clone(),pos=geom.attributes.position;
      const axis=s.top?'Z':'Y';
      const byId=[];
      for(const [id,origin,x,y,w,h] of defs){
        const verts=[];
        for(let i=0;i<pos.count;i++){
          const u=.5+pos.getX(i)*xScale,v=.5+pos['get'+axis](i)*yScale;
          if(Math.abs(u-x)<w*.493&&Math.abs(v-y)<h*.466)verts.push([i,pos['get'+axis](i)]);
        }
        if(verts.length)byId.push({id,origin,verts})
      }
      if(!byId.length){geom.dispose();continue}
      m.geometry=geom;
      setup.caps.push({byId,axis,pos,geom,scale:1/(H*yScale)})
    }
  }
  slide(setup,values){
    for(const {byId,axis,pos,geom,scale} of setup.caps||[]){
      let moved=false;
      for(const c of byId){
        const v=values[c.id]??c.origin;
        if(!Number.isFinite(v)||v===(c.last??c.origin))continue;
        c.last=v;
        for(const [i,y] of c.verts)pos['set'+axis](i,y+(v-c.origin)*scale);
        moved=true
      }
      if(moved){pos.needsUpdate=true;geom.computeBoundingSphere();geom.computeBoundingBox()}
    }
  }
  prepareModel(k,o,s){
    window.buildConverter?.(o,s);
    const face=this.plates.get(k)?.mesh;
    const solids=o.children.filter(c=>c.isMesh&&!c.userData.is_face&&!c.userData.overlay_only);
    this.setups.set(k,{model:o,s,face,solids,flat:!!face&&!face.userData.overlay_only});
    for(const mesh of solids){
      if(mesh.userData.is_relief&&face)meshFinish(mesh,face,o,s);
      const rec=this.meshes.find(r=>r.mesh===mesh);
      if(rec)rec.standard=mesh.material;
    }
    this.trackSliders(this.setups.get(k));
    this.pieces.set(k,solids);
  }
  texture(k,...args){
    const ref=this.layout.references[k];
    if(ref)this.layout.items[k]=this.setups.get(k).s;
    try{super.texture(k,...args)}finally{if(ref)delete this.layout.items[k]}
  }
  loadFaces(room){
    if(!this.setups)return;
    const state=this.getStateFor?.(room);
    const revision=state?JSON.stringify([state.mode,state.devices.map(d=>[d.id,d.on,d.pending]),state.steps.filter(s=>s.done).map(s=>s.id)]):'';
    for(const [k,setup] of this.setups){
      const plate=this.plates.get(k);
      if(setup.model.userData.converter && k===key(this.route))window.powerConverter?.(setup.model,this.panelState(k,this.data.assets[setup.s.asset].primary).values['power-signal-example']);
      if(!plate||plate.room!==room||!setup.flat)continue;
      if(k in this.layout.references&&k!==key(this.route))continue;
      const drawing=this.data.assets[setup.s.asset].primary;
      const saved=this.panelState(k,drawing);
      this.slide(setup,saved.values);
      const driven=state?.devices.some(d=>d.route===k)||setup.s.asset==='behringer-s32';
      const signature=JSON.stringify(saved)+(driven?revision:'');
      if(plate.signature===signature&&plate.assigned)continue;
      plate.signature=signature;
      plate.mesh.material=plate.standard||plate.mesh.material;
      if(driven||Object.keys(saved.values).length){
        const config=this.panelConfig(k,drawing);
        if(config){
          const svg=ArtworkEditor.exportSVG({...config,initialState:saved});
          this.texture(k,Symbol(k),'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg),true);continue;
        }
      }
      this.texture(k,drawing,window.StudioSceneTextures[drawing],false);
    }
  }
  get product(){
    return this.route.length===3&&!this.drawingMode&&this.setups?.get(key(this.route));
  }
  updatePose(now){
    super.updatePose(now);
    if(this.product&&!this.motion){
      this.camera.near=Math.max(.00035,this.pose.distance*.035);
      this.camera.updateProjectionMatrix()
    }
  }
  defaultPose(){
    const setup=this.product;
    if(!setup)return super.defaultPose();
    const {model,solids,s}=setup;
    const bounds=new T.Box3();
    model.updateWorldMatrix(true,true);
    for(const m of solids){
      if(!m.geometry.boundingBox)m.geometry.computeBoundingBox();
      bounds.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    }
    if(bounds.isEmpty())return super.defaultPose();
    const aspect=s.w/(s.top?s.d:s.h);
    const yaw=s.yaw||0,wide=aspect>3.15;
    const q=heading(yaw+(this.square?0:s.top?-.2:wide?-.29:-.4),this.square?(s.top?Math.PI/2:0):s.top?1.12:wide?.24:.31);
    const mid=bounds.getCenter(V());
    const corners=boxPoints(bounds);
    const small=this.width<520||this.height<360;
    const margin=small?1.12:1.2;
    const reserve=small?Math.min(.27,70/this.height):.07;
    const fit=this.fit(corners,q,margin,25,mid.clone());
    const half=Math.tan(25*Math.PI/360);
    for(const corner of corners){
      const v=corner.clone().sub(mid).applyQuaternion(q.clone().invert());
      fit.distance=Math.max(fit.distance,v.z+Math.abs(v.y)*(small?1.045:1.11)/(half*(1-reserve)))
    }
    fit.center.addScaledVector(V(0,1,0).applyQuaternion(q),fit.distance*half*reserve*.86);
    
    this.minRadius=bounds.getSize(V()).length()*.54;
    return fit;
  }
  zoom(f){
    super.zoom(f);
    if(this.product)this.pose.distance=Math.max(this.minRadius*.97,this.pose.distance)
  }

  frame(now){
    super.frame(now);
    const lens=document.getElementById('indicator-crop');
    if(!lens)return;
    lens.hidden=true;
    const p=this.product;
    if(!p||this.motion||p.s.asset!==lens.dataset.equipment||this.canvas.hidden)return;
    let at=null;
    if(p.flat){
      const target=this.surface?.querySelector('[id="'+lens.dataset.point+'"]');
      if(!target||this.surface.hidden)return;
      const r=target.getBoundingClientRect(),v=this.canvas.getBoundingClientRect();
      if(!r.width||!r.height)return;
      at={x:r.x+r.width*.5-v.x,y:r.y+r.height*.5-v.y}
    }else{
      let node;p.model.traverse(m=>{if(m.userData.studioEmission)node=m});
      if(!node)return;
      at=this.project(new T.Box3().setFromObject(node).getCenter(V()));
      const dot=V(0,0,1).applyQuaternion(heading(p.s.yaw||0,0)).dot(this.camera.position.clone().sub(node.getWorldPosition(V())).normalize());
      if(dot<.55)return;
    }
    if(at.x<0||at.x>this.width||at.y<0||at.y>this.height)return;
    const ctx=lens.getContext('2d'),scale=this.canvas.width/this.width;
    const cx=at.x*scale,cy=at.y*scale;
    const size=Math.min(56,Math.max(18,this.width*.04))*scale;
    ctx.clearRect(0,0,lens.width,lens.height);
    ctx.drawImage(this.canvas,cx-size*.5,cy-size*.30,size,size*.60,0,0,lens.width,lens.height);
    lens.hidden=false;
  }
  changeAppearance(drawing,square=false){
    this.drawingMode=!!drawing;this.square=square;
    this.viewport.dataset.representation=drawing?'diagram':'model';
    this.fly(this.route,!!drawing||!!this.layout.references[key(this.route)]);
  }
  setRoute(path,snap=false){
    this.square=false;
    if(path.length===4)this.drawingMode=true;
    super.setRoute(path,snap||!!this.layout.references[key(path)]||!!this.layout.references[key(this.route)]);
    this.viewport.dataset.representation=this.product?'model':path[2]?'diagram':'space';
  }
  bind(){
    super.bind();
    const up=this.canvas.onpointerup,move=this.canvas.onpointermove;
    const ray=e=>{
      this.rays.setFromCamera(new T.Vector2(e.offsetX/this.width*2-1,1-e.offsetY/this.height*2),this.camera);
      return this.rays.intersectObjects(this.product.solids,false)[0]?.object;
    };
    this.canvas.onpointermove=e=>{
      if(!this.product||this.pointer.has(e.pointerId)||this.motion)return move(e);
      const target=ray(e);
      this.canvas.style.cursor=target?.userData.partId?'pointer':target?'grab':'default';
    };
    this.canvas.onpointerup=e=>{
      const p=this.pointer.get(e.pointerId);
      if(!this.product)return up(e);
      this.pointer.delete(e.pointerId);
      if(!p||p.travel>=5||e.button!==0||this.motion)return;
      const hit=ray(e);
      if(!hit){this.select([],this.canvas);return}
      const id=hit.userData.partId;
      if(id)this.activatePiece?.(id);
    };
  }
  updateSurface(){
    const setup=this.product;
    if(!setup){
      if(this.surface?.hasAttribute('data-projected')){
        this.surface.removeAttribute('data-projected');this.surface.style.cssText='';
      }
      super.updateSurface();return
    }
    this.facing=false;
    const host=this.surface;
    if(!host)return;
    this.viewport.removeAttribute('data-editor-facing');
    host.dataset.projected='';
    host.removeAttribute('data-fallback');
    host.hidden=true;
    this.updateCue?.('');
    if(this.motion)return;
    const front=setup.flat?this.faceInfo3D(setup):null;
    if(!front){
      const pick=setup.solids.find(m=>m.userData.partId===this.cue);
      if(pick){
        const b=new T.Box3().setFromObject(pick);
        const a=this.project(b.getCenter(V()));
        this.showPartCue?.(a,this.cue);
      }
      return;
    }
    const {center,q,width,height}=front;
    const eye=this.camera.position.clone().sub(center);
    if(eye.normalize().dot(V(0,0,1).applyQuaternion(q))<.47)return;

    const w=1024,h=w*height/width;
    const u=V(width/w,0,0).applyQuaternion(q),v=V(0,-height/h,0).applyQuaternion(q);
    const top=center.clone().addScaledVector(u,-w/2).addScaledVector(v,-h/2);
    const proj=new T.Matrix4().multiplyMatrices(this.camera.projectionMatrix,this.camera.matrixWorldInverse);
    const mat=proj.multiply(new T.Matrix4().set(u.x,v.x,0,top.x,u.y,v.y,0,top.y,u.z,v.z,1,top.z,0,0,0,1)).elements;
    const m=[0,1,2,3].flatMap(i=>{
      const x=mat[4*i],y=mat[4*i+1],d=mat[4*i+3];
      return i===2?[0,0,1,0]:[(x+d)*this.width/2,(d-y)*this.height/2,0,d]
    });
    host.hidden=false;
    Object.assign(host.style,{left:'0px',top:'0px',width:w+'px',height:h+'px',transformOrigin:'0 0',transform:'matrix3d('+m.join(',')+')'});
    this.updateCue?.(this.cue)
  }
  faceInfo3D(setup){
    const {s,model}=setup;
    const q=heading(s.yaw||0,s.top?Math.PI/2:0);
    const center=model.getWorldPosition(V()).addScaledVector(V(0,0,1).applyQuaternion(q),(s.top?s.h:s.d)*.5);
    const vb=this.data.assets[s.asset].viewBox;
    const width=Math.min(s.w,(s.top?s.d:s.h)*vb[2]/vb[3]);
    return {center,q,width,height:width*vb[3]/vb[2]}
  }
  visibility(){
    if(this.held){for(const [o,visible] of this.held)o.visible=visible;this.held=null}
    super.visibility();
    const current=this.product;
    const id=key(this.route);
    const LED=this.getStateFor?.('LED');
    const enabled=d=>LED?.devices.find(x=>x.id===d)?.on;
    if(this.models?.has(signage))powerSignage(this.models.get(signage),!!enabled('signage'));
    if(this.models?.has(pc))window.powerCartDevice?.(this.models.get(pc),!!enabled('pc'));
    if(this.models?.has(drive))window.setCartTray?.(this.models.get(drive),this.cartOpen||false);
    window.StudioEmitters?.refresh(this);
    if(!current)return;
    this.canvas.hidden=false;
    if(this.motion&&this.motion.progress<.52&&!this.layout.references[id])return;
    this.held=[];
    const hide=o=>{if(o.visible){this.held.push([o,true]);o.visible=false}};
    for(const o of this.scene.children)if(!o.isLight&&o!==this.root&&o!==current.model)hide(o);
    for(const r of this.meshes)if(r.key!==id)hide(r.mesh);
    if(!current.model.visible){this.held.push([current.model,false]);current.model.visible=true}
    for(const m of current.model.children){
      const visible=!m.userData.is_face||current.flat;
      if(m.visible!==visible){this.held.push([m,m.visible]);m.visible=visible}
    }
    this.picks=[];
  }
};
})();



;

"use strict";
(()=>{
const $=id=>document.getElementById(['panel','title','settings','level'].includes(id)?'ui-'+id:id), D=StudioSceneData, L=StudioLayout, live=StudioOperations.create();
let sim=live,demonstrating=false, demoPath="";
const paths={
  search:"M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2 6 6 6",
  sliders:"M3 7h9m5 0h4M3 17h4m5 0h9M17 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM12 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  expand:"M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6", x:"m6 6 12 12M18 6 6 18",
  minus:"M5 12h14",plus:"M5 12h14M12 5v14",center:"M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 2v4m0 12v4M2 12h4m12 0h4M11 12h2",
  eye:"M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z",
  map:"M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16",
  list:"M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11",
  next:"m9 5 7 7-7 7", back:"M20 12H4m7 7-7-7 7-7",power:"M12 2v10M7 5a9 9 0 1 0 10 0",
  down:"M12 4v16l-6-6m12 0-6 6",up:"M12 20V4l6 6M6 10l6-6", undo:"M9 5 3 11l6 6M3 11h12q6 0 6 7",
  save:"M12 3v12l-5-5m10 0-5 5M4 16v5h16v-5",play:"m7 4 12 8-12 8z",pause:"M8 5v14m8-14v14"
};
const mark=key=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[key]+'"/></svg>';
document.querySelectorAll('[data-symbol]').forEach(i=>i.innerHTML=mark(i.dataset.symbol));
function el(tag,cls='',text=''){const n=document.createElement(tag);if(cls)n.className=cls;n.textContent=text;return n}
function icon(id){const i=el('i');i.innerHTML=mark(id);return i}
function button(text,click,cls='',symbol,label){
  const b=el('button',cls,text);b.onclick=click;if(symbol)b.prepend(icon(symbol));if(label){b.title=label;b.setAttribute('aria-label',label)}return b
}
function link(text,url){const n=el('a','',text);n.href=url;n.target='_blank';n.rel='noopener noreferrer';return n}
function group(...nodes){const g=el('div','group');g.append(...nodes);return g}
function pair(...nodes){const g=el('div','between');g.append(...nodes);return g}
function pressed(b,state){b.setAttribute('aria-pressed',String(!!state));return b}
function block(b,condition){b.disabled=!!condition;return b}
function row(label,caption,click,tail,index){
  const r=el('div','row'),b=button('',click);
  if(index!==undefined)b.append(el('span','idx',String(index)));
  const name=el('span','',label);if(caption)name.append(el('small','',caption));
  b.append(name);r.append(b);if(tail)r.append(tail);return r
}
const indicatorPoints={
  'behringer-s32':['power-lens','POWER'],
  'api-3124v':['power-led-illumination','POWER'],
  'canon-rc-ip100':['power-lens','POWER'],
  'midi45-eds-rack-pc-visible':['pc-center-power-switch','전원 버튼'],
  'black-lion-audio-pg-2-type-f':['clean-power-on-lens','CLEAN POWER ON'],
  'active-dmx512-splitter-observed':['splitter-power-rocker','전원 로커'],
  'steinberg-ur22c':['indicator-lens-4','USB 연결 표시'],
  'apple-mac-studio':['','전원 표시등'],
  'jbl-eon710':['','하단 표시등'],
  'jbl-305p-mkii':['','전면 표시등'],
  'neumann-kh-120-ii':['','전면 표시등'],
  'canon-cr-n100':['','POWER']
};
const names={"ACT":"시설 A · 공연","LED":"시설 B · 영상","M1":"시설 C · 크로마키","M2":"시설 D · 녹음","M3":"시설 E · 편집","M4":"시설 E-1 · 개인 촬영","M5":"시설 E-2 · 개인 촬영","UNASSIGNED":"개별 장비 · 추가 모델"};
const short=id=>({"ACT":"시설 A","LED":"시설 B","M1":"시설 C","M2":"시설 D","M3":"시설 E","M4":"시설 E-1","M5":"시설 E-2","UNASSIGNED":"개별 장비"})[id]||"개별 장비";

const book=new Map();
for(const room of D.rooms){
  book.set(room.id,{room,title:names[room.id]});
  for(const z of room.placements){
    const zone=D.placements[z],k=room.id+'/'+z, title=zone.title.replace(/^각 방 /,'');
    book.set(k,{room,zone,title});
    for(const item of zone.items){
      const asset=D.assets[item.asset],key=k+'/'+item.id;
      book.set(key,{room,zone,item,asset,title:item.asset==="led-console-visible"?"LED 컨트롤러 · 사이니지 콘솔":item.title});
      for(const part of asset.parts)book.set(key+'/'+part.id,{room,zone,item,asset,part,title:part.title});
    }
  }
}
let route=[],room='',key='',unit='',here={},panel='',view=null,handle=null,config=null,activeDrawing='',timer=null,auto=false,toastTimer,searchRoom='',scope='',inPractice=false,speed=4;
const modal=$('modal'),area=$('panel'),bottom=$('bottom'),surface=$('detail-surface'),viewport=$('viewport');
const prefix='studio3d-experience:v1:',memory=new Map();
function read(k,def){if(memory.has(k))return memory.get(k);try{return JSON.parse(localStorage.getItem(prefix+k))??def}catch{return def}}
function store(k,v){memory.set(k,v);try{localStorage.setItem(prefix+k,JSON.stringify(v))}catch{if(!memory.has('warning')){memory.set('warning',true);note('저장 공간을 사용할 수 없어 이 화면에서만 유지됩니다.')}}}
function note(s){clearTimeout(toastTimer);$('toast').textContent=s;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,3500)}
const defaults={bg:'#e9edee',finish:'studio',names:true,compact:true,motion:true};
let pref={...defaults,...read('appearance',{})};
const status=()=>L.rooms[room]?sim.view(room):null;
let speakerSide='left',ownSide='left';
const isPair=k=>k==='LED/led-audio/jbl-eon710';
const channelId=r=>read('rd-channel-'+r,'');
function currentChannel(k){
  const r=k.split('/')[0];
  return (k==='M1/m1-control/m1-3p-module'||k==='ACT/active/shelf-lighting-power')?channelId(r):'';
}
function chooseChannel(step,s){
  const config=src(step.route,book.get(step.route).asset.primary);
  const f=el('select');f.setAttribute('aria-label','연습할 R/D 회로');
  const choices=(config?.controls||[]).filter(c=>c.id.startsWith('rd-')&&c.id.endsWith('-rocker'));
  f.add(new Option('지정 회로 · 번호 미선택',''));
  choices.forEach(c=>f.add(new Option(c.label,c.id)));
  f.value=channelId(s.room);f.disabled=demonstrating||s.devices.some(d=>d.id==='rd'&&d.on&&f.value);
  f.onchange=()=>{store('rd-channel-'+s.room,f.value);sync({ok:true,view:s},false,true)};
  return f
}
function attachSide(id){
  if(id==='left'||id==='right')speakerSide=id;
  if(view)view.speakerSide=speakerSide;
}
function attachActions(d,k){
  const light=d.bindings.find(b=>b.route===k);
  return light||d.trigger||(d.id==='signage'?{control:'console-power-switch'}:d.id==='rd'&&currentChannel(k)?{control:currentChannel(k)}:null)
}
const src=(k,path)=>{
  const entry=book.get(k),c=StudioDetailEditor.resolve(entry,path);
  return c&&c.path===entry.asset.primary&&L.rooms[entry.room.id]&&window.StudioLights?
    StudioLights.config(c,entry.item.asset,isPair(k)?{...sim.view(entry.room.id),speakerSide}:sim.view(entry.room.id),k):c
};
const map=new FloorMap($('floor-map'),p=>go(p),k=>view?.highlight(k));
function applyPref(realign=false){
  if(!/^#[a-f\d]{6}$/i.test(pref.bg))pref.bg=defaults.bg;
  let [r,g,b]=pref.bg.slice(1).match(/../g).map(n=>Math.pow(parseInt(n,16)/255,2.2));
  const light=r*.2126+g*.7152+b*.0722>.32;
  const st=document.documentElement.style;
  st.setProperty('--bg',pref.bg);st.setProperty('--fg',light?'#19232c':'#ffffff');st.setProperty('--soft',light?'#43505b':'#f2f5f9');
  document.body.classList.toggle('hide-labels',!pref.names);
  document.querySelector('meta[name=theme-color]').content=pref.bg;
  map.compact=pref.compact;
  if(view){
    view.finish=pref.finish;
    view.interior?.apply(view.finish);
    view.reducedMotion=pref.motion?matchMedia('(prefers-reduced-motion: reduce)'):{matches:true};
    if(view.compact!==pref.compact)view.arrange(pref.compact);
    if(realign)view.fly(route,true);
    view.requestFrame();
  }
  for(const id of ['motion','names','compact'])$(id).checked=pref[id];
  document.querySelectorAll('[data-tone]').forEach(n=>pressed(n,n.dataset.tone===pref.bg));
  document.querySelectorAll('[data-finish]').forEach(n=>pressed(n,n.dataset.finish===pref.finish));
  $('custom').value=pref.bg;
  $('spacing').textContent=pref.compact?'공간 간격 넓히기':'영역 사이 거리 줄이기';
}
function adjust(k,v){pref[k]=v;store('appearance',pref);applyPref(k==='motion');chromeUI()}
for(const [tone,label] of [['#e9edee','안개색'],['#f6f3ea','아이보리'],['#d5e0ec','하늘색'],['#cbdad2','세이지'],['#213141','남청색'],['#ffffff','흰색']]){
  const b=button('',()=>adjust('bg',tone),'',null,label);
  b.dataset.tone=tone;b.style.setProperty('--tone',tone);$('colors').append(b)
}
const custom=el('input');custom.id='custom';custom.type='color';custom.title='직접 선택';custom.setAttribute('aria-label',custom.title);custom.oninput=()=>adjust('bg',custom.value);$('colors').append(custom);
for(const [id,label] of [['studio','공간별 기본'],['maple','메이플'],['felt','흡음 펠트']]){
  const b=button(label,()=>adjust('finish',id));b.dataset.finish=id;b.prepend(el('span',id));$('finishes').append(b)
}
for(const k of ['motion','compact','names'])$(k).onchange=e=>adjust(k,e.target.checked);
$('restore').onclick=()=>{pref={...defaults};store('appearance',pref);applyPref(true);chromeUI()};
function dialog(which,title){
  stopAuto();$('modal-title').textContent=title;
  for(const id of ['finder','map','prefs'])$(id).hidden=which!==id;
  if(!modal.open)modal.showModal();
  if(which==='map'){map.route=route;map.update(true)}
}
$('cancel').onclick=()=>modal.close();
modal.addEventListener('click',e=>{if(e.target!==modal)return;const r=modal.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)modal.close()});
$('map-toggle').onclick=()=>dialog('map','스튜디오 배치');
$('spacing').onclick=()=>{adjust('compact',!pref.compact);map.update(true)};
$('settings').onclick=()=>dialog('prefs','공간 설정');
function search(k='',filter=''){
  searchRoom=k;scope=filter;$('query').value='';dialog('finder',k?(names[k]||'장비 목록'):'장비 찾기');
  results();$('query').focus()
}
const normalize=s=>s.toLowerCase().replace(/[\s·_\-]/g,'');
function results(){
  const f=$('filters'),res=$('results'),q=normalize($('query').value);
  f.replaceChildren();res.replaceChildren();
  for(const [v,t] of [['','전체'],['device','장비'],['area','구역'],['ref','참고 도면']]){
    f.append(pressed(button(t,()=>{scope=v;results()}),v===scope))
  }
  if(searchRoom)f.append(button('모든 방',()=>{searchRoom='';$('modal-title').textContent='장비 찾기';results()}));
  let hits=[];
  for(const [k,a] of book){
    if(a.part||a.room.virtual&&!a.item||searchRoom&&a.room.id!==searchRoom)continue;
    const ref=a.item&&!L.items[k],z=book.get(k.split('/').slice(0,2).join('/'))?.title;
    if(scope==='ref'&&!ref || scope==='device'&&!a.item||scope==='area'&&(!a.zone||a.item))continue;
    if(!normalize([a.title,names[a.room.id],a.item?.asset||'',z||'',k].join(' ')).includes(q))continue;
    const info=[short(a.room.id),a.item?z:'',ref?'위치 미지정':''].filter(Boolean).join(' · ');
    hits.push([!a.zone?0:a.item?2:1,row(a.title,a.zone?info:'',()=>go(k),icon('next'))]);
  }
  hits.sort((a,b)=>a[0]-b[0]);res.append(...hits.map(a=>a[1]));
  if(!hits.length)res.append(el('p','','일치하는 항목이 없습니다.'));
}
$('query').oninput=results;$('query').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('results').querySelector('button')?.click()};
$('find').onclick=()=>search();
$('list').onclick=()=>search(room,'device');
function stateFor(k,path){
  const blank={format:'studio3d-artwork-state',version:1,values:{}};
  const state=demonstrating?blank:structuredClone(read(k+'|'+path,blank));
  const r=k.split('/')[0];
  if(L.rooms[r]&&path===book.get(k).asset.primary){
    const chosen=currentChannel(k);
    if(chosen)state.values[chosen]=!!sim.view(r).devices.find(d=>d.id==='rd')?.on;
    for(const d of sim.view(r).devices)for(const b of d.bindings)if(b.route===k)state.values[b.control]=d.on?b.on:b.off;
  }
  return state
}
function refreshFaces(){if(room&&view){view.loadFaces(room);view.stateLabels();view.requestFrame()}}
function unmount(){
  view?.setEditorSurface(null,route);
  handle?.destroy();handle=null;config=null;
  surface.hidden=true;surface.replaceChildren();$('tools').replaceChildren();
  viewport.removeAttribute('data-editor-fallback');
}


function pointerOnPanel(event){
  if(!surface.hasAttribute('data-projected')||!surface.style.transform)return;
  const m=new DOMMatrix(surface.style.transform),v=viewport.getBoundingClientRect();
  const x=event.clientX-v.left,y=event.clientY-v.top;
  const a=m.m11-x*m.m14,b=m.m21-x*m.m24,c=x*m.m44-m.m41;
  const d=m.m12-y*m.m14,e=m.m22-y*m.m24,f=y*m.m44-m.m42,det=a*e-b*d;
  if(Math.abs(det)>1e-9)return new DOMPoint((c*e-f*b)/det,(a*f-d*c)/det)
}
function mount(){
  unmount();
  if(!here.item)return;
  config=src(unit,activeDrawing||here.asset.primary);if(!config)return;
  const path=config.path,ref=unit,refRoom=room,asInstalled=path===here.asset.primary;
  view?.setDrawing(route,path,config.viewBox);
  let initial=stateFor(unit,path), mine;
  const onStateChange=state=>{
    if(!mine||mine!==handle||unit!==ref||demonstrating||heldAction)return;
    const result=[],before=status()?.next;
    let rejected=false;
    if(asInstalled&&L.rooms[refRoom]){
      const ch=currentChannel(ref);
      if(ch&&typeof state.values[ch]==='boolean'&&state.values[ch]!==initial.values[ch]){
        const rd=sim.toggle(refRoom,'rd',state.values[ch]);
        if(rd.ok)result.push({id:'rd'});else{note(rd.message);rejected=true}
      }
      for(const d of sim.view(refRoom).devices)for(const b of d.bindings){
        if(b.route!==ref||state.values[b.control]===initial.values[b.control])continue;
        if(typeof state.values[b.control]!=='boolean'){rejected=true;continue}
        const action=sim.toggle(refRoom,d.id,state.values[b.control]===b.on);
        if(!action.ok){note(action.message);rejected=true}
        else result.push(d);
      }
    }
    store(ref+'|'+path,state);
    if(view&&ref.endsWith('/external-optical-drive')){
      view.cartOpen=state.values['tray-position']===1;view.requestFrame()
    }
    initial=stateFor(ref,path);
    if(rejected||result.length){
      stopAuto();queueMicrotask(()=>{
        if(handle!==mine)return;
        if(!rejected&&panel==='practice'&&before?.route===key&&result.some(d=>d.id===before.deviceId)){
          afterStep(before,{ok:true,view:status()});return
        }
        mount();
        refreshFaces();chromeUI();drawPanel(true);
      })
    }else if(asInstalled){clearTimeout(view?.refreshTimer);if(view)view.refreshTimer=setTimeout(()=>{view?.loadFaces(refRoom);view?.requestFrame()},75)}
  };
  mine=handle=ArtworkEditor.mount($('tools'),{...config,compact:true,stageHost:surface,fixedView:true,initialState:initial,pointerOnPanel,instanceId:prefix+ref+'|'+path,onStateChange});
  if(here.part)handle.selectControl(here.part.id);
  if(view&&ref.endsWith('/external-optical-drive'))view.cartOpen=initial.values['tray-position']===1;
  view?.setEditorSurface(surface,route);
  if(!view){surface.hidden=false;surface.dataset.fallback='';viewport.dataset.editorFallback=''}
}
let pulse=null;
surface.addEventListener('pointerdown',e=>{
  const id=e.target.closest('[data-artwork-target]')?.dataset.artworkTarget;
  pulse=id&&e.button===0?{id,x:e.clientX,y:e.clientY,n:e.pointerId}:null;
},true);
function release(id){
  if(!here.item||config?.path!==here.asset.primary)return;
  if(demonstrating)return;
  const d=status()?.devices.find(d=>d.trigger?.route===unit&&d.trigger.control===id||id==='console-power-switch'&&d.id==='signage');
  if(!d)return;
  if(d.on&&d.id==='pc'){note('컴퓨터는 운영체제에서 정상 종료하세요.');return}
  setTimeout(()=>{if(d.route===unit)operate(d)},0)
}
surface.addEventListener('pointerup',e=>{const p=pulse;pulse=null;if(p&&p.n===e.pointerId&&Math.hypot(e.clientX-p.x,e.clientY-p.y)<6)release(p.id)},true);
surface.addEventListener('pointercancel',()=>pulse=null);
surface.addEventListener('keyup',e=>{if([' ','Enter'].includes(e.key))release(e.target.dataset.artworkTarget)},true);
function stopAuto(){
  clearTimeout(timer);if(!auto)return;
  auto=false;if(panel==='practice')drawPanel(true)
}
let heldAction=null,holdTimer;
function clearHold(){
  clearTimeout(holdTimer);heldAction=null;delete document.body.dataset.reviewing;
}
function finishHold(){
  if(!heldAction)return;
  clearHold();currentStep();drawPanel();chromeUI()
}
function afterStep(n,res){
  const next=res.view.next;
  if(!res.ok||(!n.deviceId&&n.id!=='s32')||!next||!here.item||n.route!==key||
     (next.route===key&&(!isPair(key)||next.deviceId===n.deviceId))){
    sync(res,true);return;
  }

  clearHold();
  document.body.dataset.reviewing='true';heldAction={label:n.label,check:StudioLessons(room,n,res.view.mode)?.check,value:n.value!==false};
  sync(res,false);
  holdTimer=setTimeout(finishHold,1550)
}
function show(kind){
  clearHold();
  if(kind!=='practice'){stopAuto();if(demonstrating)leaveDemo(false)}
  panel=kind;
  if(kind)document.body.dataset.panel=kind;else delete document.body.dataset.panel;
  $('drawer').hidden=!kind;$('drawer').dataset.kind=kind;
  chromeUI();drawPanel(false);
  view?.resize();
}
function dismiss(){if(panel==='rooms')inPractice=false;show('')}
function operate(d){
  if(demonstrating)return;
  stopAuto();
  if(heldAction)return;
  const before=status()?.next;
  if(d.id==='rd'&&!d.on&&!channelId(room)){
    begin();note('지정된 회로 번호를 먼저 선택하세요.');return
  }
  if(isPair(d.route))attachSide(d.id);
  const res=sim.toggle(room,d.id);
  if(panel==='practice'&&before?.deviceId===d.id&&key===before.route&&res.ok){
    afterStep(before,res);return;
  }
  if(res.ok)note(d.label+' · '+(d.activity?(d.on?'중지':'시작'):(d.on?'OFF':'ON')));
  sync(res,false,true)
}
function sync(res,focus=false,keep=false){
  if(!res.ok){note(res.message);stopAuto();return}
  const next=res.view.next;
  if(focus&&next&&isPair(next.route))attachSide(next.deviceId);
  if(!next){clearTimeout(timer);auto=false}
  if(!demonstrating&&!res.view.persistent)note('브라우저 저장이 제한되어 현재 화면에서만 유지됩니다.');
  refreshFaces();
  if(focus&&next&&key!==next.route){go(next.route,{keepPanel:true,scheduled:true,replace:true});return}
  if(here.item)mount();
  chromeUI();drawPanel(keep)
}
function currentStep(){
  const next=status()?.next;
  if(!next)return;
  if(isPair(next.route)){attachSide(next.deviceId);if(key===next.route){mount();chromeUI()}}
  if(key===next.route){view?.fly(route);drawPanel();return}
  go(next.route,{keepPanel:true,scheduled:true,replace:true})
}
function leaveDemo(restore=true){
  clearTimeout(timer);auto=false;demonstrating=false;sim=live;
  document.body.removeAttribute('data-showing');
  if(view)view.ops=sim;
  if(isPair(demoPath))attachSide(ownSide);
  refreshFaces();
  if(restore)go(demoPath,{keepPanel:true,replace:true,scheduled:true});
  else mount();
}
function play(){
  clearHold();
  if(auto){stopAuto();return}
  if(!status()?.next)return;
  if(!demonstrating){
    ownSide=speakerSide;demoPath=key;
    sim=live.rehearsal();
    demonstrating=true;document.body.dataset.showing='true';if(view)view.ops=sim;
    mount();refreshFaces();chromeUI()
  }
  auto=true;currentStep();drawPanel(true);
  function tick(){
    if(!auto||panel!=='practice')return;
    const s=status();
    if(!s?.next){stopAuto();return}
    if(s.mode==='close'){
      const d=s.devices.find(d=>d.on&&d.activity);
      if(d){sync(sim.toggle(room,d.id,false),false);timer=setTimeout(tick,speed*1000);return}
    }
    const out=sim.step(room,s.next.id);
    sync(out,false);
    if(auto)timer=setTimeout(()=>{
      if(!auto)return;currentStep();
      timer=setTimeout(tick,speed*1000)
    },1000);
  }
  timer=setTimeout(tick,speed*1000)
}
function start(mode,reset=false){
  clearHold();
  $("toast").hidden=true;
  stopAuto();
  if(demonstrating)leaveDemo(false);
  const old=status(),practice=reset||mode==='close'&&old.mode!=='close'&&!old.devices.some(d=>d.on);
  const result=sim.start(room,mode,{practice});
  if(result.ok&&practice&&mode==='close')note('마감 연습을 위해 전원이 켜진 상태로 시작합니다.');
  sync(result,true)
}
function powerButton(d){
  const word=d.activity?(d.on?'중지':'시작'):(d.on?'ON':'OFF');
  const b=pressed(button(word,()=>operate(d),d.on?'live':'pale',null,d.label+' · '+(d.activity?word:d.on?'끄기':'켜기')),d.on);
  b.dataset.device=d.id;
  return b
}
function deviceRow(d){
  const tail=d.manual?powerButton(d):el('small',d.on?'live':'',d.pending?'화면 확인 전':d.on?'ON · 자동':'OFF · 자동');
  const item=book.get(d.route);
  return row(d.label,d.activity?(d.on?'진행 중':'대기'):item?.title!==d.label?item?.title:'',()=>{if(isPair(d.route))attachSide(d.id);go(d.route,{keepPanel:true})},tail)
}
function controls(s){
  area.append(el('p','','실제 기기와 연결되지 않은 연습 상태입니다.'));
  for(const [title,arr] of [['사용 상태',s.devices.filter(d=>d.activity)],['개별 전원·상태',s.devices.filter(d=>!d.activity&&d.manual)],['전원 연동',s.devices.filter(d=>!d.manual)]]){
    if(arr.length)area.append(el('h3','',title),...arr.map(deviceRow))
  }
  if(!s.persistent)area.append(el('p','','브라우저 저장이 제한되어 있습니다.'));
  const undo=block(button('되돌리기',()=>sync(sim.undo(room),false,true),'','undo'),!s.canUndo);
  bottom.append(group(undo,button('순서 연습',()=>begin(),'primary')))
}
function begin(){
  stopAuto();if(demonstrating)leaveDemo(false);inPractice=true;
  if(!status()){show('rooms');return}
  show('practice');currentStep()
}
function modeBar(s,fn){
  const bar=el('div','seg');
  for(const [m,label] of [['open','오픈'],['close','마감']]){
    const b=pressed(button(label,()=>fn(m)),s.mode===m);
    b.dataset.mode=m;bar.append(b)
  }
  area.append(bar)
}
let orderMode;
function order(s){
  modeBar({mode:orderMode},m=>{orderMode=m;drawPanel()});
  const steps=sim.plan(room,orderMode),allowed=steps.some(t=>t.canUp||t.canDown);
  area.append(el('p','',allowed?'화살표가 있는 단계끼리 순서를 바꿀 수 있습니다. 선행 전원과 확인 순서는 고정됩니다.':'이 과정에는 순서를 바꿀 수 있는 독립 단계가 없습니다.'));
  for(const [i,t] of steps.entries()){
    const r=row(t.label,'',()=>go(t.route,{keepPanel:true}),null,i+1);
    const move=offset=>{const v=sim.move(room,orderMode,t.id,offset);sync(v,false,true);area.querySelector('[data-step="'+t.id+'"]')?.scrollIntoView({block:'nearest'})};
    r.dataset.step=t.id;
    if(t.canUp||t.canDown)r.append(block(button('',()=>move(-1),'arrow','up',t.label+' 위로'),!t.canUp),block(button('',()=>move(1),'arrow','down',t.label+' 아래로'),!t.canDown));
    area.append(r)
  }
  bottom.append(group(block(button('기본 순서',()=>sync(sim.restoreOrder(room)) ),!s.customOrder),button('연습으로',begin,'primary')))
}
function practice(s){
  if(!demonstrating)modeBar(s,m=>start(m));
  else area.append(el('strong','demo-name',(s.mode==='open'?'오픈':'마감')+' 시범 · '+(auto?'재생 중':s.next?'일시정지':'종료')));
  if(s.room==='LED'&&!demonstrating){
    const bar=el('div','seg media');bar.setAttribute('aria-label','상영 매체');
    for(const [id,text] of [['disc','디스크'],['file','파일']]){
      const tiny=pressed(button(text,()=>sync(sim.media(room,id),true)),id===s.media);
      tiny.dataset.media=id;bar.append(block(tiny,s.mode==='close'||s.devices.some(d=>d.id==='playback'&&d.on)))
    }
    area.append(bar)
  }
  const n=s.next;
  const summary=pair(el('strong','',s.completed+' / '+s.steps.length+' 단계'),button('순서 조정',()=>{orderMode=s.mode;show('order')},'','list'));
  if(demonstrating)summary.lastElementChild.remove();area.append(summary);
  const meter=el('progress');meter.max=s.steps.length;meter.value=s.completed;meter.setAttribute('aria-label','단계 진행률');
  area.append(meter);
  const card=el('section','current');card.setAttribute('aria-live','polite');
  if(heldAction){
    card.append(el('b','',heldAction.value?'조작 후 확인':'종료 확인'),el('h3','',heldAction.label),el('div','criterion',heldAction.check||'변경된 상태를 확인하세요.'));
    const action=el('div','step-action'),jump=button('다음 위치',finishHold,'primary','next');jump.id='continue-position';action.append(jump);card.append(action);
    area.append(card);pinAction();return;
  }
  if(n){
    const locate=button(key===n.route?'시점 맞춤':'위치 보기',currentStep,'','center');
    const help=StudioLessons(room,n,s.mode);
    const running=s.mode==='close'?s.devices.filter(d=>d.on&&d.activity):[];
    card.append(pair(el('b','',(n.optional?'선택 · ':'')+(help?.part||'다음 단계')),locate),el('h3','',n.label),el('p','',n.detail));
    if(n.id==='rd')card.append(chooseChannel(n,s));
    const faceLabel={'jbl-305p-mkii':'후면 전원 스위치','neumann-kh-120-ii':'후면 전원 스위치','panasonic-ag-cx10':'LCD 안쪽 전원 버튼'}[here.item?.asset];
    if(faceLabel&&n.deviceId&&n.route===unit&&view&&!demonstrating){
      const faceButton=button(faceLabel+' 보기',()=>{angle('drawing');view.fly(route,true)},'show-control','eye');
      card.append(faceButton)
    }
    if(running.length)card.append(...running.map(d=>demonstrating?el('p','',d.label+' 중'):deviceRow(d)));
    if(help){
      card.append(el('div','criterion',help.check));
      const more=el('details','why');
      more.append(el('summary','','역할과 연결 장비'),el('p','',help.purpose+' '+help.link));card.append(more)
    }
    if(!demonstrating){
    const act=button(n.value===null?'확인 완료':n.id.startsWith('disco-')&&n.id!=='disco-power'?(n.value?'조작 완료':'확인 완료'):!n.value&&['mac','pc'].includes(n.id)?'정상 종료 완료':n.value?'켜기':'끄기',()=>{stopAuto();afterStep(n,sim.step(room,n.id))},'primary',n.value===null?null:'power');
    act.id='advance';if(n.id==='rd'&&n.value&&!channelId(s.room)){act.disabled=true;act.textContent='지정 회로를 선택하세요'}if(running.length){act.disabled=true;act.textContent='진행 중인 작업을 먼저 중지하세요'}
    if(key!==n.route){
      act.textContent='현재 단계로 이동';act.onclick=currentStep;act.disabled=false
    }
    const tasks=n.optional&&key===n.route?group(button('미사용',()=>{stopAuto();sync(sim.skip(room),true)}),act):act;
    const stepAction=el('div','step-action');stepAction.append(tasks);
    card.append(stepAction);
    }
  }else{
    const ready=s.phase==='use';
    card.append(el('h3','',ready?'오픈 완료':'마감 완료'),el('p','',ready?'전원과 입력을 확인했습니다. 사용 상태를 조정하거나 마감으로 이어가세요.':'이 스튜디오의 마감 순서를 마쳤습니다.'));
    if(!demonstrating){
    if(ready)s.devices.filter(d=>d.activity).forEach(d=>{
      if(s.room==='M2'&&d.id==='record'&&s.steps.some(t=>t.id==='obs'&&t.skipped)){
        card.append(el('p','','OBS 영상 시험 미사용 · 녹화하려면 영상 시험부터 진행하세요.'))
      }else card.append(deviceRow(d))
    });
    card.append(button(ready?'마감 시작':'오픈 시작',()=>start(ready?'close':'open'),'primary'))
    }
  }
  area.append(card);
  const autoButton=block(button(auto?'일시정지':demonstrating?'시범 계속':'시범 보기',play,'pale',auto?'pause':'play'),!n);autoButton.id='play';
  const duration=el('select');duration.setAttribute('aria-label','자동 진행 간격');duration.style='width:auto;margin:0';
  for(const t of [2,4,7,12])duration.add(new Option(t+'초 간격',t,false,speed===t));
  duration.onchange=()=>{speed=Number(duration.value);if(auto){stopAuto();play()}};
  if(n)area.append(pair(autoButton,duration));
  const roadmap=el('details','roadmap');roadmap.open=!!s.expanded;
  roadmap.append(el('summary','','단계 전체 보기'));
  for(const [i,t] of s.steps.entries()){
    const r=row(t.label,t.skipped?'미사용':t.detail,()=>go(t.route,{keepPanel:true}),null,t.done?'✓':i+1);
    if(t.done)r.classList.add('done');
    if(t.id===n?.id)r.classList.add('selected');roadmap.append(r)
  }
  area.append(roadmap,el('p','',demonstrating?'시범은 내 연습 기록에 반영되지 않습니다.':'시범은 연습과 별개로 진행됩니다. 실제 시동·냉각 시간은 기기에서 확인하세요.'));
  if(demonstrating){const back=button('내 연습으로',()=>leaveDemo(true),'primary','back');back.id='resume-own';bottom.append(group(back));return}
  const undo=block(button('이전',()=>{stopAuto();sync(sim.undo(room),true)},'','undo'),!s.canUndo);undo.id='undo';
  bottom.append(group(undo,button('처음부터',()=>start(s.mode,true)),button('장치 상태',()=>show('power'),'primary')));
  pinAction()
}

function pinAction(){
  if(panel!=='practice')return;
  const act=$('drawer').querySelector('.step-action'),card=area.querySelector('.current');
  if(!act||!card)return;
  const short=matchMedia('(max-height:530px) and (orientation:landscape),(max-width:760px)').matches;
  if(short)bottom.prepend(act);else card.append(act)
}
window.addEventListener('resize',pinAction);
function details(){
  const spec=window.StudioDimensions?.[here.item.asset];
  const calibrated=view?.calibrated?.includes(unit);
  const info=el('div','info');
  if(spec){
    info.append('폭 '+spec.w+' × 높이 '+spec.h+' × 깊이 '+spec.d+' mm · ',link('제조사 자료',spec.source));
    info.append(el('small','',calibrated?'모형 비율 보정 · 설치 위치 근사':'제품 사양 · 모형 크기 근사'));
    if(spec.note)info.append(el('small','',spec.note))
  }else info.append('제품 치수 미확인');
  if(!L.items[unit])info.append(el('small','','위치 미지정 · 개별 장비'));
  else if(here.item.draft||here.item.schematic||L.items[unit].draft)info.append(el('small','',here.item.draftReason||'배치 추정 · 가상 모델'));
  if(here.asset.views.length>1){
    const select=el('select');select.setAttribute('aria-label','도면 종류');
    for(const v of here.asset.views)select.add(new Option(v.label+(v.path===here.asset.primary?' · 연동 기준':''),v.path,false,config?.path===v.path));
    select.onchange=()=>{activeDrawing=select.value;mount();angle('drawing');drawPanel(true)};
    info.append(select);
    if(config?.path!==here.asset.primary)info.append(el('small','','별도 도면 · 연습 전원과 독립'))
  }
  if(here.asset.parts.length){
    const select=el('select');select.setAttribute('aria-label','부분 확대');select.add(new Option('장비 전체 보기',unit));
    for(const p of here.asset.parts)select.add(new Option(p.title,unit+'/'+p.id,false,here.part?.id===p.id));
    select.onchange=()=>go(select.value,{keepPanel:true});info.append(select)
  }
  if(!handle)info.append(el('p','','조작 가능한 원본 도면이 없습니다.'));
  if(status()){
    const ref=sim.plan(room,'open').find(t=>t.route===unit&&!['entry','ready'].includes(t.id));
    const help=ref&&StudioLessons(room,ref,'open');
    if(help){
      const expl=el('details','why');
      expl.append(el('summary','',help.part),el('p','',help.purpose+' '+help.link),el('div','criterion',help.check));
      info.append(expl)
    }else{
      const d=status().devices.find(d=>d.route===unit&&d.detail);
      if(d)info.append(el('small','',d.detail))
    }
  }
  area.append(info);
  const actions=group(block(button('SVG 저장',saveSVG,'primary','save'),!handle));




  bottom.append(actions)
}
function saveSVG(){
  if(!handle)return;
  const url=URL.createObjectURL(new Blob([handle.serializeSVG()],{type:'image/svg+xml;charset=utf-8'}));
  const a=el('a');a.download=unit.replaceAll('/','_')+'.svg';a.href=url;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500)
}
function drawPanel(keep=false){
  const sc=keep?area.scrollTop:0,expanded=keep&&area.querySelector('details.roadmap')?.open;
  area.replaceChildren();bottom.replaceChildren();
  if(!panel)return;
  const s=status();
  const titles={power:'장치 상태',practice:'운영 연습',order:'순서 조정',rooms:'연습할 스튜디오',detail:'장비 조작'};
  $('panel-title').textContent=(s?short(room)+' · ':'')+titles[panel];
  if(panel==='rooms'){
    for(const k of StudioOperations.rooms)area.append(row(names[k],phaseTitle(sim.view(k)),()=>go(k),icon('next')))
  }
  if(panel==='detail')details();
  if(s&&panel==='practice')practice({...s,expanded});
  if(s&&panel==='order')order(s);
  if(s&&panel==='power')controls(s);
  area.scrollTop=sc;
}
function phaseTitle(s){
  if(!s)return '';
  if(s.phase==='use')return '사용 준비 완료';
  if(s.phase==='closed')return '마감 완료';
  if(!s.completed&&s.mode==='open')return '오픈 전';
  return (s.mode==='open'?'오픈':'마감')+' '+s.completed+' / '+s.steps.length
}
function chromeUI(){
  view?.stateLabels();
  const s=status(),stage=['overview','room','placement','item','part'][route.length];
  document.body.dataset.stage=stage;
  const next=s?.next;
  const goal=!heldAction&&panel==='practice'&&here.item&&config?.path===here.asset.primary&&next?.route===unit&&s.devices.find(d=>d.id===next.deviceId);
  const focus=goal&&!(goal.id==='pc'&&!next.value)&&attachActions(goal,unit);
  if(view){
    view.cue=focus?.control||'';
    view.tourState=s;
    view.requestFrame();
  }
  cueAt(focus?.control||'');
  pressed($('practice'),inPractice);pressed($('explore'),!inPractice);
  const c=$('crumbs');c.replaceChildren();
  if(room){
    c.append(button('전체',()=>go([]),'','back'));
    for(let i=1;i<Math.min(route.length,3);i++){
      const p=route.slice(0,i),text=i===1?short(room):book.get(p.join('/')).title;
      if(!L.rooms[room]&&i===1||i===2&&(!L.zones[p.join('/')]||L.zones[p.join('/')].reference))continue;
      c.append(icon('next'),button(text,()=>go(p)))
    }
    if(route[3])c.append(icon('next'),button('장비',()=>go(unit)))
  }
  $('views').hidden=!!here.item;
  $('eye').hidden=!view||!s||route.length!==1;
  pressed($('eye'),view?.eye);
  $('list').hidden=!s;
  $('camera').hidden=!view||!!here.item&&!L.items[unit]&&view.drawingMode;
  const dock=$('dock');dock.replaceChildren();
  const d=s?.devices.filter(d=>d.route===(unit||key)&&!d.activity)||[];
  const single=isPair(unit)?d.find(t=>t.id===speakerSide):here.item&&d.length===1?d[0]:null;
  if(single?.manual){
    const b=powerButton(single);if(isPair(unit))b.prepend(speakerSide==='left'?'왼쪽 ':'오른쪽 ');b.prepend(icon('power'));dock.append(block(b,demonstrating||heldAction))
  }else if(single) dock.append(button(single.pending?'공급 중':'연동 '+(single.on?'ON':'OFF'),()=>show('power'),single.on?'live':''));
  if(here.item&&!demonstrating)dock.append(pressed(button('장비 조작',()=>{if(panel!=='detail')angle('drawing');show(panel==='detail'?'':'detail')},'','sliders'),panel==='detail'));
  if(s&&panel!=='practice'&&(!here.item||!single))dock.append(pressed(button('장치 상태',()=>show(panel==='power'?'':'power'),'','power'),panel==='power'));
  if(inPractice&&s&&panel!=='practice'&&panel!=='order'&&!here.item)dock.append(button('연습 계속',begin,'primary'));
  dock.hidden=dock.children.length===0;
  $('level').textContent=!room?''+(pref.compact?'공간 간격 축소':'넓은 간격'):here.item?(L.items[unit]?short(room)+'  /  '+book.get(route.slice(0,2).join('/')).title:'참고 장비 · 위치 미지정'):route[1]?names[room]:phaseTitle(s);
  $('title').textContent=here.title||'전체 스튜디오';
  $('sub').textContent=!room&&inPractice?'연습할 공간을 선택하세요.':here.item&&config?.path!==here.asset.primary?'별도 도면 · 연습 전원과 독립':'';
  setAngleUI();strip(s,d);
  document.title=(here.title||'전체 스튜디오')+' · Studio 3D';
  $('hover-label').hidden=true;
}
function setAngleUI(){
  $('angleBar').hidden=!here.item||!view;
  $('view-square').textContent=(view?.setups?.get(unit)?.s.top??L.items[unit]?.top??L.library?.[here.item?.asset]?.top)?'상면':'정면';
  const selected=route[3]||view?.drawingMode?'drawing':view?.square?'square':'model';
  for(const id of ['model','square','drawing'])pressed($('view-'+id),id===selected);
  if(view)$('camera').hidden=!!here.item&&!L.items[unit]&&selected==='drawing';
}
function angle(id){
  if(!view||!here.item)return;
  if(id!=='drawing'&&route[3])go(unit,{keepPanel:true});
  if(id!=='drawing'&&activeDrawing&&activeDrawing!==here.asset.primary){activeDrawing='';mount();drawPanel(true)}
  view.changeAppearance(id==='drawing',id==='square');
  setAngleUI();
}
for(const id of ['model','square','drawing'])$('view-'+id).onclick=()=>angle(id);
function strip(s,ds){
  const strip=$('stateStrip');strip.replaceChildren();strip.hidden=true;
  if(!s)return;
  if(here.zone&&!here.item&&ds.length){
    for(const d of ds)strip.append(el('span',d.on?'lit':'',d.label+' '+(d.on?'ON':'OFF')));
    strip.hidden=false;return
  }
  if(!here.item)return;
  const parts=ds.filter(d=>d.kind!=='status'||!d.manual||d.id==='camera');
  for(const d of parts){
    if(d.id==='rd'&&!currentChannel(unit))continue;
    const waiting=d.pending||d.source&&d.on&&s.mode==='open'&&!s.steps.some(t=>t.id==='ready'&&t.done);
    const text=(d.id==='left'?'왼쪽 ':d.id==='right'?'오른쪽 ':'')+(waiting?'전원 공급 · 시동 확인 전':d.on?'전원 ON':'전원 OFF');
    if(ds.length>1&&['left','right'].includes(d.id)&&!demonstrating){
      const b=pressed(button(text,()=>{if(heldAction)return;attachSide(d.id);mount();chromeUI();refreshFaces()},d.on?'lit':'',null,d.label+' 보기'),d.id===speakerSide);b.dataset.side=d.id;strip.append(b)
    }else strip.append(el('span',waiting?'standby':d.on?'lit':'',text))
  }
  for(const d of s.devices.filter(d=>d.activity&&d.route===unit&&d.on))strip.append(el('span','rec',d.label+' 중'));
  if(currentChannel(unit))strip.append(el('span','',config?.controls.find(c=>c.id===currentChannel(unit))?.label.split(' · ')[0]||'지정 회로'));
  else if(ds.some(d=>d.id==='rd'))strip.append(el('span','','번호 미선택 · 점등 확인 불가'));
  if(ds.some(d=>d.id==='signage')&&ds[0].on)strip.append(el('span','',s.devices.some(d=>d.id==='playback'&&d.on)?'상영 중':'출력 별도 확인'));
  if(ds.some(d=>d.on&&['wing','ls1'].includes(d.id)))strip.append(el('span','','점등 예시'));
  if(here.item.asset==='behringer-s32')strip.append(el('span',s.steps.some(t=>t.id==='s32'&&t.done)?'lit':'',s.steps.some(t=>t.id==='s32'&&t.done)?'전원 확인 · 신호 별도':'전원 미확인'));
  const lamp=indicatorPoints[here.item.asset];
  if(lamp&&(ds.length||here.item.asset==='behringer-s32')&&view){
    const lens=el('canvas');lens.id='indicator-crop';lens.dataset.point=lamp[0];lens.dataset.equipment=here.item.asset;lens.width=180;lens.height=108;lens.hidden=true;
    lens.title=lamp[1]+' 확대';lens.setAttribute('aria-label',lens.title);strip.append(lens)
  }
  strip.hidden=!strip.children.length
}
function cueAt(id){
  const marker=$('tour-guide');
  marker.hidden=true;
  if(!id||surface.hidden||view?.motion)return;
  const target=surface.querySelector('[data-artwork-target="'+CSS.escape(id)+'"]');
  if(!target)return;
  const b=target.getBoundingClientRect(),v=viewport.getBoundingClientRect();
  const x=b.left+b.width/2-v.left,y=b.top+b.height/2-v.top;
  if(x<2||x>v.width-2||y<2||y>v.height-2||!b.width||!b.height)return;
  const above=b.top-v.top>90||b.bottom-v.top>v.height-42;
  const ref=target.getAttribute('aria-label')||'조작 위치';
  marker.querySelector('span').textContent=id==='sequence-control'?'SEQUENCE':id==='pc-center-power-switch'?'전원 버튼':ref.split(' · ')[0];
  marker.hidden=false;
  const offset=Math.max(5,Math.min(v.width-marker.offsetWidth-5,x-marker.offsetWidth/2));
  marker.style.setProperty('--anchor',(x-offset)+'px');
  marker.classList.toggle('below',!above);
  marker.style.left=offset+'px';marker.style.top=(above?b.top-v.top-marker.offsetHeight-16:b.bottom-v.top+16)+'px';
}
function fallbackUI(){
  const f=$('fallback');f.replaceChildren();f.hidden=!!view||!!here.item;if(f.hidden)return;
  f.append(el('p','','3D를 표시할 수 없어 도면과 목록으로 엽니다.'));
  for(const [k,a] of book)if(!a.part&&!a.room.virtual&&(room?k.startsWith((route[1]?key:room)+'/')&&a.item:!a.zone))f.append(button(a.title,()=>go(k)))
}
function routeKey(input){
  let k=Array.isArray(input)?input.join('/'):input;
  if(!book.has(k))return '';
  const a=book.get(k);
  if(!a.item&&(a.room.virtual||L.zones[k]?.reference))return a.room.virtual?'':a.room.id;
  return k
}
function go(input,opts={}){
  clearHold();
  const k=routeKey(input);
  if(!opts.scheduled){stopAuto();if(demonstrating)leaveDemo(false)}
  if(modal.open)modal.close();
  const wasRoom=room,prior=unit;
  key=k;route=k?k.split('/'):[];room=route[0]||'';unit=route.slice(0,3).join('/');here=book.get(k)||{};
  if(prior!==unit)activeDrawing='';
  if(isPair(unit))attachSide(opts.scheduled?status()?.next?.deviceId:speakerSide);
  if(view&&(!route[3]&&(prior!==unit||route.length!==3||view.route.length===4)))view.drawingMode=false;
  if(!opts.history && location.hash.slice(1)!==k){
    try{history[opts.replace?'replaceState':'pushState'](null,'','#'+k)}catch{location.hash=k}
  }
  let kind=panel;
  if(!room||!L.rooms[room])kind='';
  else if(wasRoom!==room)kind=inPractice?'practice':'';
  else if(kind==='detail'&&!opts.keepPanel||kind==='detail'&&!here.item)kind='';

  mount();map.route=route;
  show(kind);fallbackUI();
  view?.setRoute(route,!!opts.snap);setAngleUI();
  if(!opts.scheduled)$('toast').hidden=true;
  if(!opts.keepPanel&&!opts.snap)viewport.focus({preventScroll:true});
}
function pop(){
  let k='';try{k=decodeURIComponent(location.hash.slice(1))}catch{}
  if(k!==key)go(k,{history:true})
}
window.addEventListener('hashchange',pop);
$('practice').onclick=begin;
$('explore').onclick=()=>{inPractice=false;dismiss()};
$('home').onclick=()=>go([]);
$('close').onclick=dismiss;
$('eye').onclick=()=>{view?.eyeMode(!view.eye);pressed($('eye'),view?.eye)};
$('near').onclick=()=>view?.zoom(.8);
$('far').onclick=()=>view?.zoom(1.25);
$('center').onclick=()=>{if(view?.eye)view.eyeMode(false);else view?.fly(route);pressed($('eye'),false)};
$('expand').hidden=!document.fullscreenEnabled;
$('expand').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}catch{note('브라우저에서 전체 화면을 허용하지 않았습니다.')}};
document.addEventListener('fullscreenchange',()=>{$('expand').setAttribute('aria-label',$('expand').title=document.fullscreenElement?'전체 화면 종료':'전체 화면')});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAuto()});
window.addEventListener('pagehide',stopAuto);
window.addEventListener('pointerdown',()=>document.body.classList.remove('key-nav'),true);
window.addEventListener('keydown',e=>{
  if(e.key==='Tab')document.body.classList.add('key-nav');
  if(modal.open||e.defaultPrevented||e.isComposing)return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();search();return}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&handle){e.preventDefault();saveSVG();return}
  if(e.key==='Escape'){
    e.preventDefault();
    if(auto)stopAuto();else if(panel)dismiss();else if(view?.eye)$('eye').click();else if(room)go(route.slice(0,-1));
  }
});
function blank(e){
  if(!room||view?.motion||e.target!==$('stage')&&e.target!==viewport)return;
  if(!surface.hidden){
    const r=surface.getBoundingClientRect();
    if(e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom)return;
  }
  go([])
}
$('stage').addEventListener('click',blank);
function unavailable(){
  if(view)view.destroy();view=null;
  $('loading').hidden=true;$('scene-labels').replaceChildren();viewport.querySelector('canvas')?.remove();
  mount();fallbackUI();chromeUI()
}
try{
  view=new TourScene(viewport,$('scene-labels'),D,structuredClone(L),p=>go(p),unavailable);
  view.getStateFor=r=>L.rooms[r]?sim.view(r):null;
  view.showPartCue=(pt,id)=>{
    if(!id||pt.z>1||pt.x<0||pt.x>view.width||pt.y<0||pt.y>view.height)return;
    const marker=$('tour-guide');marker.querySelector('span').textContent=id==='console-power-switch'?'전원 스위치':'전원 버튼';marker.hidden=false;
    const x=Math.max(6,Math.min(pt.x-marker.offsetWidth/2,view.width-marker.offsetWidth-6));
    marker.classList.remove('below');marker.style.left=x+'px';marker.style.top=(pt.y-marker.offsetHeight-32)+'px';
    marker.style.setProperty('--anchor',pt.x-x+'px')
  };
  view.activatePiece=id=>{
    if(demonstrating)return;
    if(['console-power-switch','m60-power-button'].includes(id))release(id);
    if(id==='closed-drive-eject-cap'||id==='tray-push-example'){
      const st=stateFor(unit,config.path);
      st.values['tray-position']=view.cartOpen?0:1;store(unit+'|'+config.path,st);
      mount();view.fly(route,true)
    }
  };
  view.roomTitle=id=>names[id];view.ops=sim;view.updateCue=cueAt;view.onHover=k=>view.highlight(k);view.onDirection=(x,z,a)=>map.direction(x,z,a);
  view.panelState=stateFor;view.panelConfig=src;
  view.canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();unavailable()})
}catch(e){unavailable()}
applyPref();
let first='';try{first=decodeURIComponent(location.hash.slice(1))}catch{}
go(first,{snap:true,history:true});
})();

