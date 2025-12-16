import * as THREE from 'three';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createVRMAnimationClip, VRMAnimationLoaderPlugin, VRMLookAtQuaternionProxy } from '@pixiv/three-vrm-animation';
import { AnimationHandler } from './animation.js';

import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

export class AvatarLoader {
  //constructor(canvasId) {
  constructor(canvasId, onReadyCallback) { 
    this.scene = new THREE.Scene();
    this.lookAtTarget = new THREE.Object3D();
    this.scene.add(this.lookAtTarget);

    const canvas = document.getElementById(canvasId);
    this.camera = new THREE.PerspectiveCamera(30.0, canvas.width / canvas.height, 0.1, 100.0);
    this.camera.position.set(0.0, 2.0, 6.0);

    //this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    // ▼▼▼ 以下のように修正 ▼▼▼
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    //this.renderer.setClearColor(0xffffff, 1);
    this.renderer.setClearColor(0x000000, 0); // 透明


    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.screenSpacePanning = true;
    this.controls.target.set(0.0, 1.0, 0.0);
    this.controls.update();

    this.setupLights();

/*     const white = 0xffffff, lightintensity = 1000, lightDistance = 10;
    const keyLight = new THREE.SpotLight(white);
    const fillLight = new THREE.SpotLight(white);
    const backLight = new THREE.SpotLight(white);
    keyLight.position.set(-lightDistance, lightDistance, lightDistance);
    keyLight.angle = Math.PI/10;
    keyLight.target = this.lookAtTarget;
    keyLight.power = lightintensity;
    this.scene.add(keyLight);
    fillLight.position.set(lightDistance, lightDistance, lightDistance);
    fillLight.angle = Math.PI/15;
    fillLight.target = this.lookAtTarget;
    fillLight.power = lightintensity * 0.3;
    this.scene.add(fillLight);
    backLight.position.set(0, this.lookAtTarget.position.y, -lightDistance);
    backLight.angle = Math.PI/10;
    backLight.target = this.lookAtTarget;
    backLight.power = lightintensity * 0.8;
    this.scene.add(backLight); */

    //環境マッピング
    new RGBELoader().load('/HDRI/citrus_orchard_road_puresky_128.hdr', (texture) => {
    //new RGBELoader().load('/HDRI/citrus_orchard_road_puresky_4k.hdr', (texture) => {
    texture.mapping = THREE.EquirectangularReflectionMapping;
    this.scene.environment = texture; // PBRマテリアルの環境光
    this.scene.environmentIntensity = 0.8;
    //this.scene.background = texture;  // 背景もSkyboxにしたい場合
    });

    this.loader = new GLTFLoader();
    this.loader.crossOrigin = 'anonymous';
    this.loader.register((parser) => new VRMLoaderPlugin(parser));
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));

    this.currentAnimation = 0;
    this.rooptimer = 0;
    this.mixer = null;
    this.vrm = null;
    this.clips = [];
    this.clock = new THREE.Clock();
    this.animationStarted = true;
    this.lipSyncInterval = null;

    this.animationHandler = null;

    // ★追加: アニメーションループ用のフック
    this.onAnimate = null;
    this.onAfterRender = null;
    
    // ★追加: 初期化完了時にコールバックを呼ぶ
    if (onReadyCallback) {
      onReadyCallback(this.renderer);
    }

    this.startAnimation();
  }

  setupLights() {
    const lightintensity = 2000;
    const lightDistance = 10;
    const white = 0xffffff;
    
    // Key Light
    const keyLight = new THREE.SpotLight(white);
    keyLight.position.set(lightDistance, lightDistance*0.1, lightDistance);
    keyLight.angle = Math.PI/10;
    keyLight.target = this.lookAtTarget;
    keyLight.power = lightintensity;
    this.scene.add(keyLight);
  }

  async loadModelFromFile(vrmFile, vrmaFiles = []) {
    // VRMロード
    const vrmBuffer = await vrmFile.arrayBuffer();
    const gltfVrm = await this.loader.parseAsync(vrmBuffer, '', null);
    this.vrm = gltfVrm.userData.vrm;
    VRMUtils.removeUnnecessaryVertices(this.vrm.scene);
    VRMUtils.combineSkeletons(this.vrm.scene);
    this.vrm.scene.traverse((obj) => { obj.frustumCulled = false; });

    // --- ここから自動センタリング処理 ---
    const box = new THREE.Box3().setFromObject(this.vrm.scene);
    const center = box.getCenter(new THREE.Vector3());
    this.vrm.scene.position.sub(center);

    // OrbitControlsのターゲットもモデル中心に
    this.controls.target.copy(new THREE.Vector3(0, 0, 0)); // 必要に応じてY値調整
    this.controls.update();
    // --- ここまで ---

    const lookAtQuatProxy = new VRMLookAtQuaternionProxy(this.vrm.lookAt);
    lookAtQuatProxy.name = 'lookAtQuaternionProxy';
    this.vrm.scene.add(lookAtQuatProxy);
    //this.vrm.scene.position.set(-1, 0.5, 0);
    this.scene.add(this.vrm.scene);
    this.mixer = new THREE.AnimationMixer(this.scene);

    // VRMAロード
    this.clips = [];
    for (const file of vrmaFiles) {
      const buffer = await file.arrayBuffer();
      const gltfVrma = await this.loader.parseAsync(buffer, '', null);
      const vrmAnimation = gltfVrma.userData.vrmAnimations[0];
      const clip = createVRMAnimationClip(vrmAnimation, this.vrm);

        // ルートの.positionトラックを除去
/*       clip.tracks = clip.tracks.filter(track => {
        return !(
          track.name.match(/hips\.position/) ||
          track.name.match(/Armature\.position/) ||
          track.name.match(/Root\.position/)
        );
      }); */

      const a = this.mixer.clipAction(clip);
      this.clips.push(a);
    }

    // AnimationHandler再生成
    this.animationHandler = new AnimationHandler(this);
    // もしアニメ自動再生したい場合は
    // if(this.clips.length > 0) this.action(0);
  }

// 既存のactionメソッドを修正
action(animationID) {
  if (!this.animationHandler) return;
  if (animationID === -1) {
    // 全アニメ停止
    this.clips.forEach(a => a.stop && a.stop());
    this.currentAnimation = -1;
    return;
  }
  this.animationHandler.playAnimation(animationID);
  this.currentAnimation = animationID;
}


  lipSync(mode) {
    if (!this.animationHandler) return;
    return this.animationHandler.lipSync(mode);
  }

  blink(mode) {
    if (!this.animationHandler) return;
    this.animationHandler.blink(mode);
  }


  startAnimation() {
    const animateLoop = () => {
      requestAnimationFrame(animateLoop);
      const deltaTime = this.clock.getDelta();
      // ★追加: アニメーション更新前のフック
      if (this.onAnimate) {
        this.onAnimate(deltaTime);
      }
      if (this.animationHandler && this.animationHandler.mixer)
        this.animationHandler.mixer.update(deltaTime);
      if (this.animationHandler && this.animationHandler.vrm)
        this.animationHandler.vrm.update(deltaTime);
      this.renderer.render(this.scene, this.camera);
      // ★追加: レンダリング後のフック
      if (this.onAfterRender) {
        this.onAfterRender();
      }
    };
    animateLoop();
  }

  clearScene() {
    // VRM/animation削除
    if (this.vrm && this.vrm.scene) {
      this.scene.remove(this.vrm.scene);
      this.vrm = null;
      this.clips = [];
      this.mixer = null;
      this.animationHandler = null;
    }
  }

  // ▼▼▼ ここから追加 ▼▼▼
/*   saveAsImage(filename = 'character.png') {
    // モデルが読み込まれていない場合は何もしない
    if (!this.vrm) {
      alert('モデルが読み込まれていません。');
      return;
    }

    // 現在のシーンを強制的に一度レンダリングして、最新の状態をキャンバスに反映させる
    this.renderer.render(this.scene, this.camera);

    // aタグを作成してダウンロードをトリガーする
    const link = document.createElement('a');
    link.download = filename;
    link.href = this.renderer.domElement.toDataURL('image/png');
    link.click();
  } */


  saveAsImage(filename = 'character.png', scale = 4) {
    if (!this.vrm) {
      alert('モデルが読み込まれていません。');
      return;
    }

    // 1. オリジナルのサイズとアスペクト比を保存
    const originalSize = new THREE.Vector2();
    this.renderer.getSize(originalSize);
    const originalAspect = this.camera.aspect;

    // 2. 保存用の高解像度サイズを計算
    const scaledWidth = originalSize.width * scale;
    const scaledHeight = originalSize.height * scale;

    // 3. レンダラーとカメラを一時的にリサイズ
    this.renderer.setSize(scaledWidth, scaledHeight, false);
    this.camera.aspect = scaledWidth / scaledHeight;
    this.camera.updateProjectionMatrix();

    // 4. 高解像度で1フレーム描画
    this.renderer.render(this.scene, this.camera);

    // 5. 画像を生成
    const link = document.createElement('a');
    link.download = filename;
    link.href = this.renderer.domElement.toDataURL('image/png');
    link.click();

    // 6. 【重要】レンダラーとカメラのサイズを元に戻す
    this.renderer.setSize(originalSize.x, originalSize.y, false);
    this.camera.aspect = originalAspect;
    this.camera.updateProjectionMatrix();
  }

  /**
   * 背景画像を設定します。アスペクト比を維持し、はみ出す部分はクロップされます。
   * @param {string} url - 画像のURL
   * @param {function} onLoad - 読み込み完了時のコールバック
   */
  setBackground(url, onLoad) {
    const textureLoader = new THREE.TextureLoader();
    textureLoader.load(url, (texture) => {
      const canvasAspect = this.renderer.domElement.width / this.renderer.domElement.height;
      const imageAspect = texture.image.width / texture.image.height;

      const aspect = imageAspect / canvasAspect;

      // アスペクト比を比較し、テクスチャの表示範囲を調整
      if (aspect > 1) { // 画像が横長の場合
        texture.offset.x = (1 - 1 / aspect) / 2;
        texture.repeat.x = 1 / aspect;
      } else { // 画像が縦長または同じ比率の場合
        texture.offset.y = (1 - aspect) / 2;
        texture.repeat.y = aspect;
      }
      
      texture.colorSpace = THREE.SRGBColorSpace;
      this.scene.background = texture;

      if (onLoad) {
        onLoad();
      }
    });
  }

  /**
   * 背景をクリアします（透明に戻します）。
   */
  clearBackground() {
    this.scene.background = null;
  }

  // ▲▲▲ ここまで追加 ▲▲▲

}
