import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import type { InterpolatedUnit } from '../../playback/interpolator';
import { resolveArchetypeTheme } from '../assets/archetypeTheme';
import { computeGroundShadow } from '../vfx/landingDust';
import { VFX_CONFIG } from '../vfx/vfxConfig';
import { RigAnimator } from './rigKinematics';
import {
  WEAPON_MOUNT,
  computeWeaponMountPosition,
} from './rigMount';

/**
 * 二段式像素骨架的 PixiJS 表现层：
 * - 纯 TS 运动学（RigAnimator）只输出数值姿态，本类负责把姿态落到 Pixi 节点；
 * - 身体 Sprite 仅做水平镜像（scale.x = ±1），绝不随 facing 360° 旋转；
 * - 独立武器 Sprite 挂在角色身侧，随动作挥扫 / 前推发光；
 * - 脚底红/蓝阵营光环区分敌我（不给整个人物刷纯色 tint）；
 * - 独立地面阴影随 z 升高缩小变淡；角色本体随 z 抬升（伪 Z 轴）。
 */

export interface UnitRigOptions {
  readonly archetypeId: string;
  readonly bodyTexture: Texture;
  readonly weaponTexture: Texture | null;
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly weaponWidth: number;
  readonly weaponHeight: number;
  /** 阵营光环颜色（蓝 / 红）。 */
  readonly teamColor: number;
  readonly isSummon: boolean;
}

/** 阵营光环常态透明度（调细后不再压过角色本体）。 */
export const TEAM_RING_ALPHA = 0.65;
/** 阵营光环描边宽度（px）。 */
export const TEAM_RING_STROKE_WIDTH = 1.6;
const HP_BACK_COLOR = 0x18181b;
const HP_FILL_COLOR = 0x4ade80;
const HP_SHIELD_COLOR = 0xe4e4e7;
const HP_BAR_GAP_PX = 12;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function brightnessToTint(brightness: number): number {
  const b = clamp(brightness, 0, 1);
  const channel = Math.round(255 * b);
  return (channel << 16) | (channel << 8) | channel;
}

export class UnitRig {
  readonly root = new Container();

  private readonly archetypeId: string;
  private readonly bodyWidth: number;
  private readonly bodyHeight: number;
  private readonly isSummon: boolean;
  private readonly animator = new RigAnimator();

  private readonly shadow = new Graphics();
  private readonly teamRing = new Graphics();
  private readonly lift = new Container();
  private readonly chargeGlow = new Graphics();
  private readonly bodyHolder = new Container();
  private readonly body: Sprite;
  private readonly flashOverlay = new Graphics();
  private readonly weaponHolder = new Container();
  private readonly weapon: Sprite | null = null;
  private readonly weaponGlow = new Graphics();
  private readonly hpBar = new Graphics();

  private readonly baseBodyScaleX: number;
  private readonly baseBodyScaleY: number;
  private readonly baseWeaponScaleX: number = 1;
  private readonly baseWeaponScaleY: number = 1;

  private lastHp = Number.NaN;
  private lastMaxHp = Number.NaN;
  private lastShield = Number.NaN;

  constructor(options: UnitRigOptions) {
    this.archetypeId = options.archetypeId;
    this.bodyWidth = options.bodyWidth;
    this.bodyHeight = options.bodyHeight;
    this.isSummon = options.isSummon;
    const theme = resolveArchetypeTheme(options.archetypeId);

    this.root.eventMode = 'none';

    // 脚底地面椭圆阴影（独立于角色本体，随 z 缩放淡出）。
    const shadowCfg = VFX_CONFIG.groundShadow;
    const shadowRx = options.isSummon ? shadowCfg.summonRadiusX : shadowCfg.heroRadiusX;
    const shadowRy = options.isSummon ? shadowCfg.summonRadiusY : shadowCfg.heroRadiusY;
    this.shadow.ellipse(0, 0, shadowRx, shadowRy).fill({ color: 0x000000 });
    this.shadow.alpha = shadowCfg.baseAlpha;
    // 柔暗地面椭圆投影压在阵营光环正下方（随 z 升高缩小变淡）。
    this.shadow.position.set(0, 2);
    this.root.addChild(this.shadow);

    // 脚底细阵营光环（蓝 / 红），只染光环不染人物。
    const ringRx = shadowRx * 0.86;
    const ringRy = shadowRy * 0.92;
    this.teamRing
      .ellipse(0, 0, ringRx, ringRy)
      .fill({ color: options.teamColor, alpha: 0.08 });
    this.teamRing
      .ellipse(0, 0, ringRx, ringRy)
      .stroke({ width: TEAM_RING_STROKE_WIDTH, color: options.teamColor });
    this.teamRing.alpha = TEAM_RING_ALPHA;
    this.root.addChild(this.teamRing);

    // 伪 Z 轴抬升容器：z 越高整体越靠上，阴影留在原地。
    this.lift.addChild(this.chargeGlow, this.bodyHolder, this.weaponHolder);
    this.root.addChild(this.lift);

    // 蓄力光晕（重击前摇 / 法杖发光）。
    const glowY = -options.bodyHeight * 0.5;
    this.chargeGlow.circle(0, glowY, options.bodyWidth * 0.46).fill({
      color: theme.glow,
      alpha: 0.26,
    });
    this.chargeGlow.circle(0, glowY, options.bodyWidth * 0.28).fill({
      color: theme.glow,
      alpha: 0.5,
    });
    this.chargeGlow.visible = false;

    // 身体精灵（锚点在脚底，仅水平镜像 + 非等比弹性缩放）。
    this.baseBodyScaleX = options.bodyWidth / Math.max(1, options.bodyTexture.width);
    this.baseBodyScaleY = options.bodyHeight / Math.max(1, options.bodyTexture.height);
    this.body = new Sprite(options.bodyTexture);
    this.body.anchor.set(0.5, 1);
    this.body.eventMode = 'none';
    this.body.scale.set(this.baseBodyScaleX, this.baseBodyScaleY);
    this.bodyHolder.addChild(this.body);

    // 受击闪白覆盖层（预创建，逐帧只改 alpha/visible）。
    this.flashOverlay
      .ellipse(0, glowY, options.bodyWidth * 0.42, options.bodyHeight * 0.48)
      .fill({ color: 0xffffff, alpha: 1 });
    this.flashOverlay.visible = false;
    this.flashOverlay.alpha = 0;
    this.bodyHolder.addChild(this.flashOverlay);

    // 独立武器挂点（握柄贴齐 holder 原点，scale.x 跟随镜像）。
    this.weaponHolder.visible = false;
    if (options.weaponTexture && options.weaponWidth > 0 && options.weaponHeight > 0) {
      this.baseWeaponScaleX = options.weaponWidth / Math.max(1, options.weaponTexture.width);
      this.baseWeaponScaleY = options.weaponHeight / Math.max(1, options.weaponTexture.height);
      const weapon = new Sprite(options.weaponTexture);
      weapon.anchor.set(WEAPON_MOUNT.gripAnchorX, 0.5);
      weapon.eventMode = 'none';
      weapon.scale.set(this.baseWeaponScaleX, this.baseWeaponScaleY);
      this.weaponHolder.addChild(weapon);
      this.weapon = weapon;

      const orbX = options.weaponWidth * 0.52;
      this.weaponGlow.circle(orbX, 0, 9).fill({ color: theme.glow, alpha: 0.34 });
      this.weaponGlow.circle(orbX, 0, 4.5).fill({ color: theme.accent, alpha: 0.75 });
      this.weaponGlow.visible = false;
      this.weaponHolder.addChild(this.weaponGlow);
      this.weaponHolder.visible = true;
    }

    // 头顶血条 / 护盾条（跟随伪 Z 轴抬升，死亡隐藏）。
    this.hpBar.position.set(0, -(options.bodyHeight + HP_BAR_GAP_PX));
    this.lift.addChild(this.hpBar);
  }

  /** 每渲染帧同步单个角色（视觉时间驱动动作，受击闪白按真实时间衰减）。 */
  update(unit: InterpolatedUnit, visualTimeMs: number, flashStrength: number): void {
    const pose = this.animator.update(
      {
        archetypeId: this.archetypeId,
        actionState: unit.actionState,
        actionProgress: unit.actionProgress,
        facing: unit.facing,
        vx: unit.vx,
        vy: unit.vy,
        hitFlash: flashStrength,
        hp: unit.hp,
      },
      visualTimeMs,
    );

    this.root.position.set(unit.x, unit.y);

    const z = Number.isFinite(unit.z) && unit.z > 0 ? unit.z : 0;
    const shadowStyle = computeGroundShadow(z);
    this.shadow.scale.set(shadowStyle.scale);
    this.shadow.alpha = shadowStyle.alpha;
    this.lift.position.set(0, -z);

    const dead = unit.actionState === 'dead' || unit.hp <= 0;
    this.teamRing.alpha = dead ? TEAM_RING_ALPHA * 0.4 : TEAM_RING_ALPHA;

    const cos = Math.cos(pose.facing);
    const sin = Math.sin(pose.facing);
    this.bodyHolder.position.set(
      cos * pose.bodyForwardPx,
      sin * pose.bodyForwardPx + pose.bodyLiftPx,
    );
    this.bodyHolder.rotation = pose.bodyRotation;
    this.body.scale.set(
      this.baseBodyScaleX * pose.facingSign * pose.bodyScaleX,
      this.baseBodyScaleY * pose.bodyScaleY,
    );
    this.body.alpha = pose.bodyAlpha;
    this.body.tint = brightnessToTint(pose.bodyBrightness);

    this.flashOverlay.scale.set(pose.bodyScaleX, pose.bodyScaleY);
    this.flashOverlay.rotation = 0;
    const flashAlpha =
      (dead ? 0 : clamp(flashStrength, 0, 1)) * 0.7 * pose.bodyAlpha;
    this.flashOverlay.visible = flashAlpha > 0.01;
    this.flashOverlay.alpha = flashAlpha;

    this.chargeGlow.visible = pose.chargeGlow > 0.01;
    this.chargeGlow.alpha = pose.chargeGlow;
    const chargeScale = 0.8 + 0.35 * pose.chargeGlow;
    this.chargeGlow.scale.set(chargeScale);

    if (this.weapon) {
      const mount = computeWeaponMountPosition({
        bodyWidth: this.bodyWidth,
        bodyHeight: this.bodyHeight,
        facing: pose.facing,
        facingSign: pose.facingSign,
        weaponForwardPx: pose.weaponForwardPx,
        weaponLiftPx: pose.weaponLiftPx,
        weaponSidePx: pose.weaponSidePx,
      });
      this.weaponHolder.position.set(mount.x, mount.y);
      this.weaponHolder.rotation = pose.weaponAngle;
      this.weaponHolder.scale.x = pose.facingSign;
      this.weapon.alpha = pose.bodyAlpha;
      this.weapon.tint = brightnessToTint(pose.bodyBrightness);
      this.weaponGlow.visible = pose.weaponGlow > 0.01;
      this.weaponGlow.alpha = pose.weaponGlow;
      const glowScale = 0.85 + 0.35 * pose.weaponGlow;
      this.weaponGlow.scale.set(glowScale);
    }

    this.hpBar.visible = !dead;
    if (
      !dead &&
      (this.lastHp !== unit.hp ||
        this.lastMaxHp !== unit.maxHp ||
        this.lastShield !== unit.shield)
    ) {
      this.drawHpBar(unit.hp, unit.maxHp, unit.shield);
      this.lastHp = unit.hp;
      this.lastMaxHp = unit.maxHp;
      this.lastShield = unit.shield;
    }
  }

  /** seek / replay 静默清场：清空朝向迟滞与动作相位计时。 */
  reset(): void {
    this.animator.reset();
    this.lastHp = Number.NaN;
    this.lastMaxHp = Number.NaN;
    this.lastShield = Number.NaN;
  }

  /** 释放 Pixi 节点（不销毁共享资产纹理，纹理由 AssetRegistry 统一管理）。 */
  destroy(): void {
    this.body.destroy({ texture: false, textureSource: false });
    this.weapon?.destroy({ texture: false, textureSource: false });
    this.flashOverlay.destroy();
    this.shadow.destroy();
    this.teamRing.destroy();
    this.chargeGlow.destroy();
    this.weaponGlow.destroy();
    this.hpBar.destroy();
    this.root.destroy({ children: true, texture: false, textureSource: false });
  }

  private drawHpBar(hp: number, maxHp: number, shield: number): void {
    const g = this.hpBar;
    const width = this.isSummon ? 20 : 34;
    const height = this.isSummon ? 3 : 5;
    const x = -width / 2;
    const y = -height / 2;

    g.clear();
    g.rect(x - 1, y - 1, width + 2, height + 2).fill({
      color: HP_BACK_COLOR,
      alpha: 0.9,
    });

    const hpRatio = maxHp > 0 ? clamp(hp / maxHp, 0, 1) : 0;
    if (hpRatio > 0) {
      g.rect(x, y, width * hpRatio, height).fill({ color: HP_FILL_COLOR });
    }

    const shieldRatio = maxHp > 0 ? clamp(shield / maxHp, 0, 1) : 0;
    if (shieldRatio > 0) {
      g.rect(x, y - 4, width * shieldRatio, 2).fill({
        color: HP_SHIELD_COLOR,
        alpha: 0.9,
      });
    }
  }
}
