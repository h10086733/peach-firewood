# 桃源砍柴

一款原创的写实三维劈柴小游戏。桃花溪边有一只柴墩，点一下，斧头落下，木柴顺着纹理裂开，碎块滚到草地上。

每劈够一定次数就捆成一捆柴，码在柴墩旁边，天色也往前走一步：清晨、正午、黄昏、入夜，入夜后灯笼会亮。第一捆要劈 8 次，之后每捆多 2 次，最多 16 次。

## 本地运行

```bash
npm install
npm run dev
```

开发服务器地址是 `http://127.0.0.1:4317`。生产构建用 `npm run build`，预览用 `npm run preview`。

## 怎么玩

- 点木柴：沿点击的位置、顺着视线方向劈开。倒下的木块也能继续劈。
- 拖动：左右转动视角，上下调整俯仰。
- 右上角按钮：开关声音。浏览器要求先有一次点击，声音才能播放。

## 代码结构

| 文件 | 内容 |
| --- | --- |
| `src/game.ts` | 主循环、点击、斧头动作、物理、换柴 |
| `src/wood.ts` | 木柴截面、切割和网格生成 |
| `src/world.ts` | 材质加载、草地、木屑、柴墩、树影 |
| `src/grove.ts` | 桃林、溪水、远山、花瓣、灯笼、昼夜变化 |
| `src/woodpile.ts` | 捆好的柴堆 |
| `src/chips.ts` | 劈柴时飞溅的碎屑 |
| `src/post.ts` | 景深和色调 |
| `src/audio.ts` | 音效播放 |

用到 [Three.js](https://threejs.org/) 和 [Rapier](https://rapier.rs/) 物理引擎。

## 素材来源

全部为 CC0，可以商用，不强制署名。

- [Poly Haven](https://polyhaven.com/)：`bark_willow_02`、`bark_brown_02`、`forest_ground_04`、`leafy_grass`、`white_maple_veneer`、`rough_wood`、`wooden_axe_02`、`epping_forest_01`
- [ambientCG](https://ambientcg.com/)：`TreeEnd002`、`TreeEnd003`、`TreeEnd004`、`TreeEnd005`
- 桃树、溪水、远山、花瓣、灯笼，以及溪水声、挥斧声、低音和捆柴音效由代码生成
- [Freesound](https://freesound.org/) 录音，均经过剪辑：
  - 劈柴：[585324](https://freesound.org/s/585324/)、[220951](https://freesound.org/s/220951/)、[655325](https://freesound.org/s/655325/)、[249158](https://freesound.org/s/249158/)、[177045](https://freesound.org/s/177045/)
  - 碰撞和落地：[319213](https://freesound.org/s/319213/)、[325274](https://freesound.org/s/325274/)、[449955](https://freesound.org/s/449955/)、[732684](https://freesound.org/s/732684/)
  - 林间鸟鸣：[844605](https://freesound.org/s/844605/)

## 投稿抖音小站前

这是网页版。推荐流首屏只能用单击，拖动旋转要放到点进详情页之后。还要按官方手册检查安全区、包体积和作品包格式。
# peach-firewood
