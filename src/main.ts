import Phaser from 'phaser';
import './style.css';
import './ui/accountDialog.css';
import { GAME_HEIGHT, GAME_WIDTH } from './config/gameConfig';
import { BootScene } from './scenes/BootScene';
import { CodexScene } from './scenes/CodexScene';
import { MainMenuScene } from './scenes/MainMenuScene';
import { RankingScene } from './scenes/RankingScene';
import { TrainingScene } from './scenes/TrainingScene';
import { WorldMapScene } from './scenes/WorldMapScene';
import { CombatScene } from './scenes/CombatScene';
import { installAudioGestureUnlock } from './services/audio';
import { initMobileDisplay } from './app/mobileDisplay';

async function bootGame(): Promise<void> {
  // 等待系统字体（Noto Serif SC / Noto Sans SC）就绪后再生成 Canvas 标题与文字，避免首帧字体回退。
  try {
    await document.fonts.ready;
  } catch {
    // 字体 API 不可用时继续，浏览器会按 font-family 自动回退。
  }

  const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game',
    width: GAME_WIDTH,
    height: GAME_HEIGHT,
    backgroundColor: '#06121f',
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: GAME_WIDTH,
      height: GAME_HEIGHT,
    },
    render: {
      antialias: true,
      pixelArt: false,
      roundPixels: false,
    },
    input: {
      activePointers: 2,
    },
    disableContextMenu: true,
    banner: false,
    scene: [
      BootScene,
      MainMenuScene,
      RankingScene,
      WorldMapScene,
      CombatScene,
      TrainingScene,
      CodexScene,
    ],
  };

  const game = new Phaser.Game(config);
  installAudioGestureUnlock();
  game.events.once(Phaser.Core.Events.READY, () => {
    const canvas = game.canvas;
    if (!canvas) return;
    canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-label', '西行问道：西游记原著知识闯关游戏画面');
    canvas.tabIndex = 0;
  });
}

initMobileDisplay();
void bootGame();
