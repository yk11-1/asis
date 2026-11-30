// The style ids, their names and the default live in favicon-style.ts, which
// holds no icon bytes: the settings store imports that, so a bundle that never
// draws a favicon (the guides.show viewer, which has a size budget) carries
// none of the icons below. Each icon is also marked pure, so a bundle drops
// the ones it never reads.

import type { FaviconStyle } from './favicon-style';
import { SQUID_SVG } from './squid-mark';

export { DEFAULT_FAVICON_STYLE, FAVICON_STYLE_CHOICES, isFaviconStyle, type FaviconStyle } from './favicon-style';

/**
 * The previous monochrome Asis favicon as the tab shows it: 16x16, 32x32, and
 * 48x48 hand-rendered RGBA frames embedded byte for byte. The browser picks
 * the 16 frame on 1x displays and 32 on retina displays.
 * Source SHA-256: c4be7887c82deeb31e0eacb52b98589ccfc9031cae38580ec465caa144897809
 */
export const FAVICON_ICO_BASE64 = /* @__PURE__ */ [
  "AAABAAMAEBAAAAEAIABoBAAANgAAACAgAAABACAAqBAAAJ4EAAAwMAAAAQAgAKglAABGFQAAKAAAABAAAAAgAAAAAQAgAAAAAABA",
  "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAdHR1qKSkpqikpKaopKSmqKSkpqikpKaopKSmqKSkpqikpKaopKSmqKSkpqikpKaopKSmq",
  "HR0dagAAAAAdHR1qNDQ0/yEhIf8hISH/ISEh/yEhIf8nJyf/eHh4/3h4eP8nJyf/ISEh/yEhIf8hISH/ISEh/zQ0NP8dHR1qKSkp",
  "qiEhIf8KCgr/CgoK/woKCv9OTk7/1tbW//Hx8f/x8fH/1tbW/05OTv8KCgr/CgoK/woKCv8hISH/KSkpqikpKaohISH/CgoK/zMz",
  "M/+7u7v//////5mZmf8eHh7/Hh4e/5mZmf//////u7u7/zMzM/8KCgr/ISEh/ykpKaopKSmqISEh/4WFhf/4+Pj/wsLC/zMzM/8K",
  "Cgr/CgoK/woKCv8KCgr/MzMz/8LCwv/4+Pj/hYWF/yEhIf8pKSmqKSkpqiEhIf/W1tb/oKCg/woKCv9+fn7/////////////////",
  "oKCg/woKCv8KCgr/oKCg/9bW1v8hISH/KSkpqikpKaohISH/1tbW/4WFhf8KCgr/R0dH/4WFhf+FhYX/ra2t//////8lJSX/CgoK",
  "/4WFhf/W1tb/ISEh/ykpKaopKSmqISEh/9bW1v+FhYX/CgoK/2JiYv+tra3/ra2t/7u7u///////hYWF/woKCv+FhYX/1tbW/yEh",
  "If8pKSmqKSkpqiEhIf/W1tb/hYWF/woKCv+Li4v//////93d3f/W1tb/1tbW/2JiYv8KCgr/hYWF/9bW1v8hISH/KSkpqikpKaoh",
  "ISH/1tbW/4WFhf8KCgr/LCws//////+tra3/hYWF/4WFhf9HR0f/CgoK/4WFhf/W1tb/ISEh/ykpKaopKSmqISEh/9bW1v+goKD/",
  "CgoK/woKCv+goKD/////////////////fn5+/woKCv+goKD/1tbW/yEhIf8pKSmqKSkpqiEhIf+FhYX/+Pj4/8LCwv8zMzP/CgoK",
  "/woKCv8KCgr/CgoK/zMzM//CwsL/+Pj4/4WFhf8hISH/KSkpqikpKaohISH/CgoK/zMzM/+7u7v//////5mZmf8eHh7/Hh4e/5mZ",
  "mf//////u7u7/zMzM/8KCgr/ISEh/ykpKaopKSmqISEh/woKCv8KCgr/CgoK/05OTv/W1tb/8fHx//Hx8f/W1tb/Tk5O/woKCv8K",
  "Cgr/CgoK/yEhIf8pKSmqHR0dajQ0NP8hISH/ISEh/yEhIf8hISH/Jycn/3h4eP94eHj/Jycn/yEhIf8hISH/ISEh/yEhIf80NDT/",
  "HR0dagAAAAAdHR1qKSkpqikpKaopKSmqKSkpqikpKaopKSmqKSkpqikpKaopKSmqKSkpqikpKaopKSmqHR0dagAAAACAAQAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAAKAAAACAAAABAAAAAAQAgAAAA",
  "AACAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4ODhUYGBhOGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZ",
  "GRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRgYGE4ODg4VAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAhISGANzc3/y8vL/8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp",
  "/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/Ly8v/zc3N/8hISGAAAAAAAAAAAAAAAAAISEhgDAwMP8TExP/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8eHh7/Hh4e/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/ExMT/zAwMP8hISGAAAAAAA4ODhU3Nzf/ExMT/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8RERH/fn5+//Hx8f/x8fH/fn5+/xEREf8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ExMT",
  "/zc3N/8ODg4VGBgYTi8vL/8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/XFxc/+Tk5P//////////////",
  "////////5OTk/1xcXP8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/Ly8v/xgYGE4ZGRlVKSkp/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/8LCwv////////////////+np6f/p6en/////////////////8LCwv8zMzP/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8pKSn/GRkZVRkZGVUpKSn/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/Hh4e",
  "/5mZmf/////////////////Jycn/QEBA/woKCv8KCgr/QEBA/8nJyf////////////////+ZmZn/Hh4e/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/ykpKf8ZGRlVGRkZVSkpKf8KCgr/CgoK/woKCv8KCgr/ERER/3d3d//x8fH////////////k5OT/YmJi/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/2JiYv/k5OT////////////x8fH/d3d3/xEREf8KCgr/CgoK/woKCv8KCgr/KSkp/xkZGVUZGRlV",
  "KSkp/woKCv8KCgr/CgoK/05OTv/W1tb////////////4+Pj/i4uL/xgYGP8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/xgYGP+Li4v/+Pj4////////////1tbW/05OTv8KCgr/CgoK/woKCv8pKSn/GRkZVRkZGVUpKSn/CgoK/woKCv9paWn/////////",
  "////////ra2t/yUlJf8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8lJSX/ra2t////////",
  "/////////2lpaf8KCgr/CgoK/ykpKf8ZGRlVGRkZVSkpKf8KCgr/CgoK/4WFhf//////8fHx/0dHR/8KCgr/CgoK/woKCv9paWn/",
  "ra2t/62trf+tra3/ra2t/62trf+tra3/kpKS/xEREf8KCgr/CgoK/woKCv8KCgr/R0dH//Hx8f//////hYWF/woKCv8KCgr/KSkp",
  "/xkZGVUZGRlVKSkp/woKCv8KCgr/hYWF///////W1tb/CgoK/woKCv8KCgr/Hh4e////////////////////////////////////",
  "////////cHBw/woKCv8KCgr/CgoK/woKCv8KCgr/1tbW//////+FhYX/CgoK/woKCv8pKSn/GRkZVRkZGVUpKSn/CgoK/woKCv+F",
  "hYX//////9bW1v8KCgr/CgoK/woKCv8KCgr/oKCg/9bW1v/W1tb/1tbW/9bW1v/W1tb/8fHx///////Pz8//CgoK/woKCv8KCgr/",
  "CgoK/woKCv/W1tb//////4WFhf8KCgr/CgoK/ykpKf8ZGRlVGRkZVSkpKf8KCgr/CgoK/4WFhf//////1tbW/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv9+fn7///////////86Ojr/CgoK/woKCv8KCgr/CgoK/9bW1v//////hYWF/woK",
  "Cv8KCgr/KSkp/xkZGVUZGRlVKSkp/woKCv8KCgr/hYWF///////W1tb/CgoK/woKCv8KCgr/CgoK/xgYGP8zMzP/MzMz/zMzM/8z",
  "MzP/MzMz/0dHR////////////5mZmf8KCgr/CgoK/woKCv8KCgr/1tbW//////+FhYX/CgoK/woKCv8pKSn/GRkZVRkZGVUpKSn/",
  "CgoK/woKCv+FhYX//////9bW1v8KCgr/CgoK/woKCv8RERH/5OTk////////////////////////////////////////////8fHx",
  "/xEREf8KCgr/CgoK/woKCv/W1tb//////4WFhf8KCgr/CgoK/ykpKf8ZGRlVGRkZVSkpKf8KCgr/CgoK/4WFhf//////1tbW/woK",
  "Cv8KCgr/CgoK/xgYGP/4+Pj////////////////////////////////////////////x8fH/GBgY/woKCv8KCgr/CgoK/9bW1v//",
  "////hYWF/woKCv8KCgr/KSkp/xkZGVUZGRlVKSkp/woKCv8KCgr/hYWF///////W1tb/CgoK/woKCv8KCgr/CgoK/6enp///////",
  "/////2lpaf9cXFz/XFxc/1xcXP9cXFz/XFxc/yUlJf8KCgr/CgoK/woKCv8KCgr/1tbW//////+FhYX/CgoK/woKCv8pKSn/GRkZ",
  "VRkZGVUpKSn/CgoK/woKCv+FhYX//////9bW1v8KCgr/CgoK/woKCv8KCgr/QEBA////////////d3d3/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv/W1tb//////4WFhf8KCgr/CgoK/ykpKf8ZGRlVGRkZVSkpKf8KCgr/CgoK/4WFhf//",
  "////1tbW/woKCv8KCgr/CgoK/woKCv8KCgr/1tbW///////x8fH/1tbW/9bW1v/W1tb/1tbW/9bW1v+goKD/CgoK/woKCv8KCgr/",
  "CgoK/9bW1v//////hYWF/woKCv8KCgr/KSkp/xkZGVUZGRlVKSkp/woKCv8KCgr/hYWF///////W1tb/CgoK/woKCv8KCgr/CgoK",
  "/woKCv93d3f///////////////////////////////////////////8eHh7/CgoK/woKCv8KCgr/1tbW//////+FhYX/CgoK/woK",
  "Cv8pKSn/GRkZVRkZGVUpKSn/CgoK/woKCv+FhYX///////Hx8f9HR0f/CgoK/woKCv8KCgr/CgoK/xEREf+SkpL/ra2t/62trf+t",
  "ra3/ra2t/62trf+tra3/aWlp/woKCv8KCgr/CgoK/0dHR//x8fH//////4WFhf8KCgr/CgoK/ykpKf8ZGRlVGRkZVSkpKf8KCgr/",
  "CgoK/2lpaf////////////////+tra3/JSUl/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/yUlJf+tra3/////////////////aWlp/woKCv8KCgr/KSkp/xkZGVUZGRlVKSkp/woKCv8KCgr/CgoK/05OTv/W1tb/////////",
  "///4+Pj/i4uL/xgYGP8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/xgYGP+Li4v/+Pj4////////////1tbW/05OTv8K",
  "Cgr/CgoK/woKCv8pKSn/GRkZVRkZGVUpKSn/CgoK/woKCv8KCgr/CgoK/xEREf93d3f/8fHx////////////5OTk/2JiYv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv9iYmL/5OTk////////////8fHx/3d3d/8RERH/CgoK/woKCv8KCgr/CgoK/ykpKf8ZGRlVGRkZ",
  "VSkpKf8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8eHh7/mZmZ/////////////////8nJyf9AQED/CgoK/woKCv9AQED/ycnJ////",
  "/////////////5mZmf8eHh7/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/KSkp/xkZGVUZGRlVKSkp/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/MzMz/8LCwv////////////////+np6f/p6en/////////////////8LCwv8zMzP/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8pKSn/GRkZVRgYGE4vLy//CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/1xcXP/k5OT//////////////////////+Tk5P9cXFz/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/y8v",
  "L/8YGBhODg4OFTc3N/8TExP/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/xEREf9+fn7/8fHx//Hx8f9+",
  "fn7/ERER/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8TExP/Nzc3/w4ODhUAAAAAISEhgDAwMP8TExP/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8eHh7/Hh4e/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/ExMT/zAwMP8hISGAAAAAAAAAAAAAAAAAISEhgDc3N/8vLy//KSkp/ykpKf8pKSn/KSkp/ykp",
  "Kf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/ykpKf8pKSn/KSkp/y8vL/83",
  "Nzf/ISEhgAAAAAAAAAAAAAAAAAAAAAAAAAAADg4OFRgYGE4ZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlV",
  "GRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGRkZVRkZGVUZGRlVGBgYTg4ODhUAAAAAAAAAAAAAAADgAAAHwAAA",
  "A4AAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAHAAAAD4AAABygAAAAwAAAAYAAAAAEAIAAAAAAAgCUAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFhYWQCoq",
  "KrE1NTX/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84",
  "ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zU1Nf8qKiqx",
  "FhYWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAkJCSONTU1/yEhIf8TExP/CwsL/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CwsL/xMTE/8hISH/NTU1/yQkJI4AAAAAAAAAAAAAAAAAAAAAAAAAACQkJI4w",
  "MDD/Dw8P/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/Dw8P/zAwMP8kJCSOAAAAAAAAAAAAAAAAFhYWQDU1Nf8PDw//CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/6CgoP+goKD/MzMz/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/w8PD/81NTX/FhYWQAAAAAAAAAAA",
  "KioqsSEhIf8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/xgYGP+ZmZn/+Pj4////////////+Pj4/5mZmf8YGBj/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8hISH/KioqsQAAAAAAAAAANTU1/xMTE/8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8RERH/cHBw//Hx8f/////////////////////////////////x8fH/",
  "cHBw/xEREf8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8TExP/NTU1",
  "/wAAAAAAAAAAODg4/wsLC/8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/0dH",
  "R//W1tb//////////////////////////////////////////////////////9bW1v9HR0f/CgoK/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8LCwv/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8sLCz/tLS0////////////////////////////3d3d/1VVVf9VVVX/3d3d",
  "////////////////////////////tLS0/ywsLP8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/GBgY/5KSkv/4",
  "+Pj///////////////////////Hx8f93d3f/ERER/woKCv8KCgr/ERER/3d3d//x8fH///////////////////////j4+P+SkpL/",
  "GBgY/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv9paWn/5OTk////////////////////////////oKCg/yUlJf8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8lJSX/oKCg////////////////////////////5OTk/2lpaf8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/R0dH/8/Pz///////",
  "/////////////////////8LCwv86Ojr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/zo6Ov/CwsL/////",
  "///////////////////////Pz8//R0dH/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/yUlJf+np6f////////////////////////////k5OT/YmJi/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/YmJi/+Tk5P///////////////////////////6enp/8lJSX/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/fn5+//j4+P//////////",
  "////////////+Pj4/4WFhf8RERH/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/xEREf+FhYX/+Pj4///////////////////////4+Pj/fn5+/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAA",
  "AAAAODg4/woKCv8KCgr/CgoK/woKCv9HR0f///////////////////////////+np6f/JSUl/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/JSUl/6enp///////////",
  "/////////////////0dHR/8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////",
  "////////z8/P/0dHR/8KCgr/CgoK/woKCv8KCgr/CgoK/05OTv+FhYX/hYWF/4WFhf+FhYX/hYWF/4WFhf+FhYX/hYWF/4WFhf9w",
  "cHD/GBgY/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv9HR0f/z8/P/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/",
  "ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/aWlp",
  "////////////////////////////////////////////////////////////z8/P/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9c",
  "XFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/p6en////////////////////////////////////////////",
  "/////////////////////0BAQP8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK",
  "/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/R0dH//j4+P///////////////////////////////////////////////////////////6CgoP8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/",
  "CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/x4eHv8zMzP/MzMz/zMzM/8zMzP/MzMz",
  "/zMzM/8zMzP/MzMz//Hx8f////////////Hx8f8YGBj/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xc",
  "XP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/5mZmf////////////////9paWn/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4",
  "/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/zo6Ov/////////////////Jycn/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz////////",
  "/////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////",
  "MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/ERER/5KSkv+tra3/ra2t/62trf+tra3/ra2t/62trf+tra3/ra2t/62trf/4+Pj/////",
  "////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAA",
  "AAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/i4uL////////",
  "////////////////////////////////////////////////////////////////////i4uL/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////",
  "////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/oKCg////////////////////////////////////////////////////",
  "////////////////////////oKCg/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8K",
  "Cgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "QEBA///////////////////////////////////////////////////////////////////////Jycn/JSUl/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woK",
  "Cv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/9bW1v////////////////8zMzP/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/",
  "CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/3d3d/////////////////+SkpL/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8K",
  "Cgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/xgYGP/4+Pj////////////x8fH/",
  "MzMz/zMzM/8zMzP/MzMz/zMzM/8zMzP/MzMz/zMzM/8eHh7/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz////////////////",
  "/1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv+np6f////////////////////////////////////////////////////////////4",
  "+Pj/R0dH/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAA",
  "ODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv9AQED/////",
  "////////////////////////////////////////////////////////////p6en/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz////",
  "/////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////",
  "////MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/z8/P////////////////////////////////////////////",
  "////////////////aWlp/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4",
  "/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9cXFz/////////////////z8/P/0dHR/8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/GBgY/3BwcP+FhYX/hYWF/4WFhf+FhYX/hYWF/4WFhf+FhYX/hYWF/4WFhf9OTk7/CgoK/woKCv8KCgr/CgoK/woKCv9H",
  "R0f/z8/P/////////////////1xcXP8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv9HR0f/",
  "//////////////////////////+np6f/JSUl/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/JSUl/6enp////////////////////////////0dHR/8KCgr/CgoK/woK",
  "Cv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/fn5+//j4+P//////////////////////+Pj4/4WFhf8R",
  "ERH/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/xEREf+FhYX/",
  "+Pj4///////////////////////4+Pj/fn5+/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/yUlJf+np6f////////////////////////////k5OT/YmJi/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/YmJi/+Tk5P///////////////////////////6enp/8lJSX/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/R0dH/8/Pz///////",
  "/////////////////////8LCwv86Ojr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/zo6Ov/CwsL/////",
  "///////////////////////Pz8//R0dH/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv9paWn/5OTk////////////////////////////oKCg/yUlJf8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8lJSX/oKCg////////////////////////////5OTk/2lpaf8KCgr/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/GBgY/5KSkv/4+Pj///////////////////////Hx8f93d3f/ERER/woKCv8KCgr/ERER/3d3d//x8fH/////////",
  "//////////////j4+P+SkpL/GBgY/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAA",
  "AAAAODg4/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8sLCz/tLS0////////////",
  "////////////////3d3d/1VVVf9VVVX/3d3d////////////////////////////tLS0/ywsLP8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/ODg4/wAAAAAAAAAAODg4/wsLC/8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/0dHR//W1tb/////////////////////////////////////////////",
  "/////////9bW1v9HR0f/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8LCwv/",
  "ODg4/wAAAAAAAAAANTU1/xMTE/8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8RERH/cHBw//Hx8f/////////////////////////////////x8fH/cHBw/xEREf8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8TExP/NTU1/wAAAAAAAAAAKioqsSEhIf8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/xgYGP+ZmZn/+Pj4////////////",
  "+Pj4/5mZmf8YGBj/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8hISH/KioqsQAAAAAAAAAAFhYWQDU1Nf8PDw//CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/MzMz/6CgoP+goKD/MzMz/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/w8PD/81NTX/FhYWQAAAAAAAAAAAAAAAACQkJI4wMDD/",
  "Dw8P/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK",
  "/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woK",
  "Cv8KCgr/Dw8P/zAwMP8kJCSOAAAAAAAAAAAAAAAAAAAAAAAAAAAkJCSONTU1/yEhIf8TExP/CwsL/woKCv8KCgr/CgoK/woKCv8K",
  "Cgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/",
  "CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CgoK/woKCv8KCgr/CwsL/xMTE/8hISH/NTU1/yQkJI4AAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAFhYWQCoqKrE1NTX/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4",
  "OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84ODj/ODg4/zg4OP84",
  "ODj/ODg4/zU1Nf8qKiqxFhYWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAD///////8AAPAAAAAADwAA4AAAAAAHAADAAAAAAAMAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACA",
  "AAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAA",
  "AAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEA",
  "AIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAA",
  "AAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAgAAAAAABAACAAAAAAAEAAIAAAAAAAQAAwAAAAAADAADgAAAAAAcAAPAAAAAA",
  "DwAA////////AAA=",
].join("");

export const FAVICON_ICO_DATA_URL = `data:image/x-icon;base64,${FAVICON_ICO_BASE64}`;

export const FAVICON_ICO_BYTES = /* @__PURE__ */ Uint8Array.from(
  atob(FAVICON_ICO_BASE64),
  (char) => char.charCodeAt(0),
);

/**
 * The monochrome asis favicon as one PNG (32x32, matching the .ico 32 frame),
 * embedded byte for byte. `/favicon.png` answers with it for anything that
 * still links that URL, and the Inbox draws its tab-count badge over it.
 * Source SHA-256: 65737eedc067032a18a2d7b83d5e1ea39e4d7dab5386be0f931ff3ab30a33494
 */
export const FAVICON_PNG_BASE64 = /* @__PURE__ */ [
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAB6ElEQVR42s2Xr47CQBDGqxEkDbkETBMEAgUJggSFq6vDoXA4HI6c",
  "QeFwOByKl8ChcDxBXwCHm8uvyTbL3pZtc+2VSSZp2p35vs6/3fU8TZrN5le73Y46nc6sCsU3GJ5Nut3u93g8lsFgIP1+vxLFNxhg",
  "/QIfDofSarWk0Wjk1iAIEi1iAwZYKQlCAqsi4L7vy2azkcfjkSjPvCtCAswkHeSF0OQ1ns/nEsexmMI7vuX1AybYHsVBflwGo9FI",
  "LpfLC+jpdEpUF9aw1uUPTLCdBMjx4XB4AblerzKdTtM1PPNOF2ze1YeTADldr9dJjvUwLxaLTKd809ODLT5s9fGWQBRFcr/fU0fP",
  "51N2ux05c4aWNazFRgm+8JmLwHK5fAnl+XyWXq9XqNVQbLDVBd9OAtvtNg1fGIbW1Oz3+8S5TXUQFB8qjfjOTYCw2f6MnLrELD6V",
  "zlIIKGf8Fc+mHo/HTJs/E6DdlBCJvPVQGgF96JBrJp+ptoIthQDtpbdWlpAas11LIUD12/YAGwFz8JSWAv6MOW8qraaP4MpqIEvZ",
  "jpVMJpPqCNBittZTg+Z2u1XXBQwXl6xWq/II2EYxrZc1ghnPtl2v8CiufTOqfTv+iAPJRxzJ/u1QWvuxvPaLSe1Xs4+4nNZ5Pf8B",
  "8sEGLzeHfhYAAAAASUVORK5CYII=",
].join("");

export const FAVICON_PNG_DATA_URL = `data:image/png;base64,${FAVICON_PNG_BASE64}`;

export const FAVICON_PNG_BYTES = /* @__PURE__ */ Uint8Array.from(
  atob(FAVICON_PNG_BASE64),
  (character) => character.charCodeAt(0),
);

/**
 * @deprecated Prefer FAVICON_PNG_DATA_URL for UI and FAVICON_PNG_BYTES for servers.
 * Kept so published @plannotator/core consumers retain the existing export.
 */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <image width="64" height="64" href="${FAVICON_PNG_DATA_URL}"/>
</svg>`;

/**
 * The Face favicon: the goggles face icon PR 2975 replaced as the default
 * (64x64 PNG), embedded byte for byte from FAVICON_PNG_BASE64 at eede4aecf^1.
 * Source SHA-256: 8467d50dba314f3b72ab73ba37d406baabd8d74ed72529e853613442a8c65073
 */
export const FACE_FAVICON_PNG_BASE64 = /* @__PURE__ */ [
  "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",
].join("");

export const FACE_FAVICON_PNG_DATA_URL = `data:image/png;base64,${FACE_FAVICON_PNG_BASE64}`;

export const FACE_FAVICON_PNG_BYTES = /* @__PURE__ */ Uint8Array.from(
  atob(FACE_FAVICON_PNG_BASE64),
  (character) => character.charCodeAt(0),
);

/**
 * The Yellow favicon: the glass icon with a yellow glass (the brand studio's
 * yellow glass set, candidate B: an ink face on a yellow lens). Its
 * web/favicon.ico (16, 32 and 48, each frame hand-pixelled), embedded byte for
 * byte, as Glass's is.
 * Source SHA-256: 2c5bbca9b41885f9d07b8b17b50b65e88e236760888ede779192ccb59ff1f8e4
 */
export const YELLOW_FAVICON_ICO_BASE64 = /* @__PURE__ */ [
  "AAABAAMAEBAAAAEAIABoBAAANgAAACAgAAABACAAqBAAAJ4EAAAwMAAAAQAgAKglAABGFQAAKAAAABAAAAAgAAAAAQAgAAAAAAAA",
  "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//",
  "QLrf/wAAAABDveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/RsDj",
  "/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0rD5v9Kw+b/SsPm/0rD",
  "5v9Kw+b/SsPm/0rD5v9Kw+b/SsPm/0rD5v9Kw+b/SsPm/0rD5v9Kw+b/SsPm/0rD5v9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P92",
  "Abf/dgG3/3YBt/92Abf/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/",
  "UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1PM7P9TzOz/BAUG/wQFBv8EBQb/BAUG/wQFBv9TzOz/U8zs/wQFBv8EBQb/BAUG",
  "/wQFBv8EBQb/U8zs/1PM7P9Xz+7/BwkK/1vQ7v9b0O7/W9Du/1vQ7v8HCQr/V8/u/1fP7v8HCQr/W9Du/1vQ7v9b0O7/W9Du/wcJ",
  "Cv9Xz+7/CQwN/wkMDf9h1PH/Cw8Q/wsPEP8LDxD/YdTx/wkMDf8JDA3/YdTx/wsPEP8LDxD/Cw8Q/2HU8f8JDA3/CQwN/w8TFf8P",
  "ExX/adjz/zN2/v8LDxD/Cw8Q/2nY8/9p2PP/adjz/2nY8/8zdv7/Cw8Q/wsPEP9p2PP/DxMV/w8TFf9l1/P/HSUn/3Pb9P9z2/T/",
  "c9v0/3Pb9P9z2/T/c9v0/3Pb9P9z2/T/c9v0/3Pb9P9z2/T/c9v0/x0lJ/9l1/P/bdn1/23Z9f8sNjr/LDY6/yw2Ov8sNjr/LDY6",
  "/yw2Ov8sNjr/LDY6/yw2Ov8sNjr/LDY6/yw2Ov9t2fX/bdn1/3Tc9v903Pb/dNz2/3Tc9v903Pb/dNz2/3Tc9v903Pb/dNz2/3Tc",
  "9v903Pb/dNz2/3Tc9v903Pb/dNz2/3Tc9v973vf/e973/3ve9/973vf/e973/3ve9/973vf/e973/3ve9/973vf/e973/3ve9/97",
  "3vf/e973/3ve9/973vf/te77/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/",
  "te77/wAAAAC57/z/ue/8/7nv/P+57/z/ue/8/7nv/P+57/z/ue/8/7nv/P+57/z/ue/8/7nv/P+57/z/ue/8/wAAAACAAQAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAAKAAAACAAAABAAAAAAQAgAAAA",
  "AAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9A",
  "ut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/8AAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAABCu+D/Qrvg/0K74P9Cu+D/Qrvg/0K74P9Cu+D/Qrvg/0K74P9Cu+D/Qrvg/0K74P9Cu+D/Qrvg/0K74P9Cu+D/Qrvg",
  "/0K74P9Cu+D/Qrvg/0K74P9Cu+D/Qrvg/0K74P9Cu+D/Qrvg/0K74P9Cu+D/AAAAAAAAAAAAAAAAQ73h/0O94f9DveH/Q73h/0O9",
  "4f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9D",
  "veH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/AAAAAAAAAABFvuL/Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/",
  "Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/Rb7i/0W+4v9FvuL/Rb7i",
  "/0W+4v8AAAAARsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA",
  "4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9IweT/SMHk/0jB5P9I",
  "weT/SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/",
  "SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/SMHk/0jB5P9IweT/SMHk/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl",
  "/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD",
  "5f9Jw+X/ScPl/0nD5f9Jw+X/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9L",
  "xOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9LxOb/S8Tm/0vE5v9Mxuf/",
  "TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn",
  "/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/0zG5/9Mxuf/TMbn/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H",
  "6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f92Abf/dgG3/3YBt/92Abf/dgG3/3YBt/9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9O",
  "x+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/",
  "UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq/1DI6v9QyOr/UMjq",
  "/1DI6v9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK",
  "6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1PL7P9Ty+z/U8vs/1PL7P9T",
  "y+z/U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/",
  "U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/U8vs/1PL7P9Ty+z/VM3t/1TN7f9Uze3/VM3t/1TN7f8EBQb/BAUG/wQFBv8EBQb/BAUG",
  "/wQFBv8EBQb/BAUG/1TN7f9Uze3/VM3t/1TN7f9Uze3/VM3t/wQFBv8EBQb/BAUG/wQFBv8EBQb/BAUG/wQFBv8EBQb/VM3t/1TN",
  "7f9Uze3/VM3t/1TN7f9Wzu7/Vs7u/1bO7v9Wzu7/Vs7u/wUHCP9Zz+7/Wc/u/1nP7v9Zz+7/Wc/u/1nP7v8FBwj/Vs7u/1bO7v9W",
  "zu7/Vs7u/1bO7v9Wzu7/BQcI/1nP7v9Zz+7/Wc/u/1nP7v9Zz+7/Wc/u/wUHCP9Wzu7/Vs7u/1bO7v9Wzu7/Vs7u/1fQ7/9X0O//",
  "V9Dv/wcJCv8HCQr/XdLw/13S8P9d0vD/XdLw/13S8P9d0vD/XdLw/13S8P8HCQr/V9Dv/1fQ7/9X0O//V9Dv/wcJCv9d0vD/XdLw",
  "/13S8P9d0vD/XdLw/13S8P9d0vD/XdLw/wcJCv8HCQr/V9Dv/1fQ7/9X0O//WdHw/1nR8P9Z0fD/CAsM/wgLDP9h0/H/YdPx/2HT",
  "8f8EBQb/BAUG/wQFBv8EBQb/YdPx/wgLDP9Z0fD/WdHw/1nR8P9Z0fD/CAsM/2HT8f8EBQb/BAUG/wQFBv8EBQb/YdPx/2HT8f9h",
  "0/H/CAsM/wgLDP9Z0fD/WdHw/1nR8P9a0/H/WtPx/1rT8f8KDQ7/Cg0O/2XW8v9l1vL/Zdby/wkMDf8JDA3/CQwN/wkMDf9l1vL/",
  "Zdby/woNDv9a0/H/WtPx/woNDv9l1vL/Zdby/wkMDf8JDA3/CQwN/wkMDf9l1vL/Zdby/2XW8v8KDQ7/Cg0O/1rT8f9a0/H/WtPx",
  "/1zU8v9c1PL/XNTy/wsPEf8LDxH/adjz/2nY8/9p2PP/Exga/zN2/v8TGBr/Exga/2nY8/9p2PP/Cw8R/wsPEf8LDxH/Cw8R/2nY",
  "8/9p2PP/Exga/zN2/v8TGBr/Exga/2nY8/9p2PP/adjz/wsPEf8LDxH/XNTy/1zU8v9c1PL/YNXz/2DV8/9g1fP/FBkb/xQZG/9w",
  "2fT/cNn0/3DZ9P9ET1T/RE9U/0RPVP9ET1T/cNn0/3DZ9P9w2fT/cNn0/3DZ9P9w2fT/cNn0/3DZ9P9ET1T/RE9U/0RPVP9ET1T/",
  "cNn0/3DZ9P9w2fT/FBkb/xQZG/9g1fP/YNXz/2DV8/9j1vP/Y9bz/2PW8/8cIyX/HCMl/3Xb9P912/T/ddv0/3Xb9P912/T/ddv0",
  "/3Xb9P912/T/ddv0/3Xb9P912/T/ddv0/3Xb9P912/T/ddv0/3Xb9P912/T/ddv0/3Xb9P912/T/ddv0/3Xb9P8cIyX/HCMl/2PW",
  "8/9j1vP/Y9bz/2fX9P9n1/T/Z9f0/2fX9P9n1/T/JCww/3vc9v973Pb/e9z2/3vc9v973Pb/e9z2/3vc9v973Pb/e9z2/3vc9v97",
  "3Pb/e9z2/3vc9v973Pb/e9z2/3vc9v973Pb/e9z2/3vc9v973Pb/JCww/2fX9P9n1/T/Z9f0/2fX9P9n1/T/atn0/2rZ9P9q2fT/",
  "atn0/2rZ9P8sNjr/LDY6/yw2Ov8sNjr/LDY6/yw2Ov8sNjr/LDY6/yw2Ov8sNjr/LDY6/yw2Ov8sNjr/LDY6/yw2Ov8sNjr/LDY6",
  "/yw2Ov8sNjr/LDY6/yw2Ov8sNjr/atn0/2rZ9P9q2fT/atn0/2rZ9P9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a",
  "9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u",
  "2vX/btr1/27a9f9u2vX/btr1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/",
  "cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/cdv1/3Hb9f9x2/X/ddz2",
  "/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc",
  "9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v943fb/eN32/3jd9v943fb/eN32/3jd9v94",
  "3fb/eN32/3jd9v943fb/eN32/3jd9v943fb/eN32/3jd9v943fb/eN32/3jd9v943fb/eN32/3jd9v943fb/eN32/3jd9v943fb/",
  "eN32/3jd9v943fb/eN32/3jd9v943fb/eN32/7fu+/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73",
  "/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze",
  "9/+37vv/AAAAAH/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/",
  "4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/3/g9/9/4Pf/f+D3/wAAAAAAAAAAu+/8/4Ph+P+D4fj/",
  "g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4",
  "/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+77/z/AAAAAAAAAAAAAAAAvPD8/7zw/P+G4vj/huL4/4bi+P+G4vj/huL4/4bi",
  "+P+G4vj/huL4/4bi+P+G4vj/huL4/4bi+P+G4vj/huL4/4bi+P+G4vj/huL4/4bi+P+G4vj/huL4/4bi+P+G4vj/huL4/4bi+P+8",
  "8Pz/vPD8/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAL7w/P++8Pz/vvD8/77w/P++8Pz/vvD8/77w/P++8Pz/vvD8/77w/P++8Pz/",
  "vvD8/77w/P++8Pz/vvD8/77w/P++8Pz/vvD8/77w/P++8Pz/vvD8/77w/P++8Pz/vvD8/wAAAAAAAAAAAAAAAAAAAADwAAAPwAAA",
  "A4AAAAGAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAYAAAAHAAAAD8AAADygAAAAwAAAAYAAAAAEAIAAAAAAAACQAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//",
  "QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/9Aut//QLrf",
  "/0C63/9Aut//QLrf/0C63/9Aut//QLrf/0C63/8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQbvg/0G7",
  "4P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9B",
  "u+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/Qbvg/0G74P9Bu+D/",
  "Qbvg/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABCvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg",
  "/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K8",
  "4P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P9CvOD/Qrzg/0K84P8AAAAAAAAAAAAAAAAAAAAAAAAAAEO94f9D",
  "veH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/",
  "Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h/0O94f9DveH/Q73h",
  "/0O94f9DveH/Q73h/0O94f9DveH/AAAAAAAAAAAAAAAARL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+",
  "4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9E",
  "vuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/0S+4v9EvuL/RL7i/wAAAAAAAAAA",
  "Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i",
  "/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/",
  "4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/0W/4v9Fv+L/Rb/i/wAAAABGwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9G",
  "wOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/",
  "RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj/0bA4/9GwOP/RsDj",
  "/0bA4/9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB",
  "5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9H",
  "weT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9HweT/R8Hk/0fB5P9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/",
  "SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl",
  "/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC5f9IwuX/SMLl/0jC",
  "5f9IwuX/SMLl/0jC5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9J",
  "w+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/",
  "ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9Jw+X/ScPl/0nD5f9KxOb/SsTm/0rE5v9KxOb/SsTm",
  "/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE",
  "5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9K",
  "xOb/SsTm/0rE5v9KxOb/SsTm/0rE5v9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/",
  "S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn",
  "/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9LxOf/S8Tn/0vE5/9Mxef/TMXn/0zF",
  "5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9M",
  "xef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/",
  "TMXn/0zF5/9Mxef/TMXn/0zF5/9Mxef/TMXn/0zF5/9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo",
  "/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/ZQCg/2UAoP9lAKD/ZQCg/2UAoP9lAKD/ZQCg/2UAoP9lAKD/ZQCg/03G",
  "6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9Nxuj/Tcbo/03G6P9O",
  "x+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/",
  "gAHE/4ABxP+AAcT/gAHE/4ABxP+AAcT/gAHE/4ABxP+AAcT/gAHE/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp",
  "/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9Ox+n/Tsfp/07H6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I",
  "6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9P",
  "yOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/T8jp/0/I6f9PyOn/",
  "T8jp/0/I6f9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq",
  "/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ",
  "6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Qyer/UMnq/1DJ6v9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9R",
  "yuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/",
  "Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr/1HK6/9Ryuv/Ucrr",
  "/1HK6/9Ryuv/Ucrr/1HK6/9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL",
  "7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9S",
  "y+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9Sy+z/Usvs/1LL7P9UzOz/VMzs/1TM7P9UzOz/",
  "VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs",
  "/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM",
  "7P9UzOz/VMzs/1TM7P9UzOz/VMzs/1TM7P9Vze3/Vc3t/1XN7f9Vze3/Vc3t/1XN7f9Vze3/AgME/wIDBP8CAwT/AgME/wIDBP8C",
  "AwT/AgME/wIDBP8CAwT/AgME/wIDBP8CAwT/AgME/1XN7f9Vze3/Vc3t/1XN7f9Vze3/Vc3t/1XN7f9Vze3/AgME/wIDBP8CAwT/",
  "AgME/wIDBP8CAwT/AgME/wIDBP8CAwT/AgME/wIDBP8CAwT/AgME/1XN7f9Vze3/Vc3t/1XN7f9Vze3/Vc3t/1XN7f9Wzu7/Vs7u",
  "/1bO7v9Wzu7/Vs7u/1bO7v8DBAT/BQYH/0FKTv9BSk7/QUpO/0FKTv9BSk7/QUpO/0FKTv9BSk7/QUpO/0FKTv9BSk7/BQYH/1bO",
  "7v9Wzu7/Vs7u/1bO7v9Wzu7/Vs7u/1bO7v9Wzu7/BQYH/0FKTv9BSk7/QUpO/0FKTv9BSk7/QUpO/0FKTv9BSk7/QUpO/0FKTv9B",
  "Sk7/BQYH/wMEBP9Wzu7/Vs7u/1bO7v9Wzu7/Vs7u/1bO7v9Xz+7/V8/u/1fP7v9Xz+7/V8/u/1fP7v8GCAn/BggJ/1vQ7v9b0O7/",
  "W9Du/1vQ7v9b0O7/W9Du/1vQ7v9b0O7/W9Du/1vQ7v9b0O7/BggJ/wQFBf9Xz+7/V8/u/1fP7v9Xz+7/V8/u/1fP7v8EBQX/BggJ",
  "/1vQ7v9b0O7/W9Du/1vQ7v9b0O7/W9Du/1vQ7v9b0O7/W9Du/1vQ7v9b0O7/BggJ/wYICf9Xz+7/V8/u/1fP7v9Xz+7/V8/u/1fP",
  "7v9Y0O//WNDv/1jQ7/9Y0O//BAUG/wQFBv8HCQr/QkxQ/17S8P9e0vD/XtLw/17S8P9e0vD/XtLw/17S8P9e0vD/XtLw/17S8P9e",
  "0vD/QkxQ/wcJCv9Y0O//WNDv/1jQ7/9Y0O//WNDv/1jQ7/8HCQr/QkxQ/17S8P9e0vD/XtLw/17S8P9e0vD/XtLw/17S8P9e0vD/",
  "XtLw/17S8P9e0vD/QkxQ/wcJCv8EBQb/BAUG/1jQ7/9Y0O//WNDv/1jQ7/9Z0fD/WdHw/1nR8P9Z0fD/CAoL/wgKC/8ICgv/YdPx",
  "/2HT8f9h0/H/YdPx/2HT8f9h0/H/YdPx/2HT8f9h0/H/YdPx/2HT8f9h0/H/YdPx/wgKC/8FBgf/WdHw/1nR8P9Z0fD/WdHw/wUG",
  "B/8ICgv/YdPx/2HT8f9h0/H/YdPx/2HT8f9h0/H/YdPx/2HT8f9h0/H/YdPx/2HT8f9h0/H/YdPx/wgKC/8ICgv/CAoL/1nR8P9Z",
  "0fD/WdHw/1nR8P9a0vD/WtLw/1rS8P9a0vD/CQsM/wkLDP8JCwz/ZNXx/2TV8f9k1fH/ZNXx/wQFBv8EBQb/BAUG/wQFBv8EBQb/",
  "BAUG/wQFBv9k1fH/ZNXx/0ROUf8JCwz/WtLw/1rS8P9a0vD/WtLw/wkLDP9ETlH/ZNXx/2TV8f8EBQb/BAUG/wQFBv8EBQb/BAUG",
  "/wQFBv8EBQb/ZNXx/2TV8f9k1fH/ZNXx/wkLDP8JCwz/CQsM/1rS8P9a0vD/WtLw/1rS8P9b0/H/W9Px/1vT8f9b0/H/CQ0O/wkN",
  "Dv8JDQ7/Z9by/2fW8v9n1vL/Z9by/wcJCv8HCQr/BwkK/wcJCv8HCQr/BwkK/wcJCv9n1vL/Z9by/2fW8v8JDQ7/BQgI/1vT8f9b",
  "0/H/BQgI/wkNDv9n1vL/Z9by/2fW8v8HCQr/BwkK/wcJCv8HCQr/BwkK/wcJCv8HCQr/Z9by/2fW8v9n1vL/Z9by/wkNDv8JDQ7/",
  "CQ0O/1vT8f9b0/H/W9Px/1vT8f9c1PL/XNTy/1zU8v9c1PL/Cg4P/woOD/8KDg//atjz/2rY8/9q2PP/atjz/woNDv8KDQ7/Cg0O",
  "/woNDv8KDQ7/Cg0O/woNDv9q2PP/atjz/2rY8/9EUFT/Cg4P/wYICf8GCAn/Cg4P/0RQVP9q2PP/atjz/2rY8/8KDQ7/Cg0O/woN",
  "Dv8KDQ7/Cg0O/woNDv8KDQ7/atjz/2rY8/9q2PP/atjz/woOD/8KDg//Cg4P/1zU8v9c1PL/XNTy/1zU8v9e1fL/XtXy/17V8v9e",
  "1fL/DRES/w0REv8NERL/bdnz/23Z8/9t2fP/bdnz/xAVFv8zdv7/M3b+/xAVFv8QFRb/EBUW/xAVFv9t2fP/bdnz/23Z8/9t2fP/",
  "RlJW/0ZSVv9GUlb/RlJW/23Z8/9t2fP/bdnz/23Z8/8QFRb/M3b+/zN2/v8QFRb/EBUW/xAVFv8QFRb/bdnz/23Z8/9t2fP/bdnz",
  "/w0REv8NERL/DRES/17V8v9e1fL/XtXy/17V8v9g1fP/YNXz/2DV8/9g1fP/EhcZ/xIXGf8SFxn/cdr0/3Ha9P9x2vT/cdr0/xog",
  "Iv8zdv7/M3b+/xogIv8aICL/GiAi/xogIv9x2vT/cdr0/3Ha9P9x2vT/cdr0/3Ha9P9x2vT/cdr0/3Ha9P9x2vT/cdr0/3Ha9P8a",
  "ICL/M3b+/zN2/v8aICL/GiAi/xogIv8aICL/cdr0/3Ha9P9x2vT/cdr0/xIXGf8SFxn/EhcZ/2DV8/9g1fP/YNXz/2DV8/9i1vP/",
  "Ytbz/2LW8/9i1vP/Fx0f/xcdH/8XHR//ddv1/3Xb9f912/X/ddv1/0RPVP9ET1T/RE9U/0RPVP9ET1T/RE9U/0RPVP912/X/ddv1",
  "/3Xb9f912/X/ddv1/3Xb9f912/X/ddv1/3Xb9f912/X/ddv1/3Xb9f9ET1T/RE9U/0RPVP9ET1T/RE9U/0RPVP9ET1T/ddv1/3Xb",
  "9f912/X/ddv1/xcdH/8XHR//Fx0f/2LW8/9i1vP/Ytbz/2LW8/9l1/P/Zdfz/2XX8/9l1/P/UV9k/1FfZP8cIyb/ERUX/3nc9f95",
  "3PX/edz1/3nc9f953PX/edz1/3nc9f953PX/edz1/3nc9f953PX/edz1/3nc9f953PX/edz1/3nc9f953PX/edz1/3nc9f953PX/",
  "edz1/3nc9f953PX/edz1/3nc9f953PX/edz1/3nc9f953PX/edz1/3nc9f953PX/ERUX/xwjJv9RX2T/UV9k/2XX8/9l1/P/Zdfz",
  "/2XX8/9n2PT/Z9j0/2fY9P9n2PT/Z9j0/2fY9P8iKi3/Iiot/3ze9v983vb/fN72/3ze9v983vb/fN72/3ze9v983vb/fN72/3ze",
  "9v983vb/fN72/3ze9v983vb/fN72/3ze9v983vb/fN72/3ze9v983vb/fN72/3ze9v983vb/fN72/3ze9v983vb/fN72/3ze9v98",
  "3vb/fN72/3ze9v983vb/Iiot/yIqLf9n2PT/Z9j0/2fY9P9n2PT/Z9j0/2fY9P9p2PT/adj0/2nY9P9p2PT/adj0/2nY9P9ZaG3/",
  "JzAz/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f",
  "/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//Fx0f/xcdH/8XHR//JzAz/1lobf9p2PT/adj0/2nY",
  "9P9p2PT/adj0/2nY9P9s2fT/bNn0/2zZ9P9s2fT/bNn0/2zZ9P9s2fT/XWxy/11scv9dbHL/XWxy/11scv9dbHL/XWxy/11scv9d",
  "bHL/XWxy/11scv9dbHL/XWxy/11scv9dbHL/XWxy/11scv9dbHL/XWxy/11scv9dbHL/XWxy/11scv9dbHL/XWxy/11scv9dbHL/",
  "XWxy/11scv9dbHL/XWxy/11scv9dbHL/XWxy/2zZ9P9s2fT/bNn0/2zZ9P9s2fT/bNn0/2zZ9P9u2vX/btr1/27a9f9u2vX/btr1",
  "/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a",
  "9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u2vX/btr1/27a9f9u",
  "2vX/btr1/27a9f9u2vX/btr1/27a9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/",
  "cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1",
  "/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9w2/X/cNv1/3Db9f9z2/X/c9v1/3Pb",
  "9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z",
  "2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/",
  "c9v1/3Pb9f9z2/X/c9v1/3Pb9f9z2/X/c9v1/3Pb9f913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2",
  "/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc",
  "9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v913Pb/ddz2/3Xc9v93",
  "3fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/",
  "d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932",
  "/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v933fb/d932/3fd9v963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re",
  "9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/96",
  "3vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/et73/3re9/963vf/",
  "et73/3re9/+97/v/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73",
  "/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze",
  "9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/3ze9/983vf/fN73/73v+/8AAAAAft/3/37f9/9+3/f/ft/3/37f9/9+",
  "3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/",
  "ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3/37f9/9+3/f/ft/3",
  "/37f9/9+3/f/ft/3/wAAAAAAAAAAv/D8/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg",
  "+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B",
  "4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/geD4/4Hg+P+B4Pj/v/D8/wAAAAAAAAAAAAAAAMDw/P+D4fj/",
  "g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4",
  "/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph+P+D4fj/g+H4/4Ph",
  "+P+D4fj/g+H4/4Ph+P/A8Pz/AAAAAAAAAAAAAAAAAAAAAAAAAADB8Pz/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F",
  "4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/",
  "heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/4Xh+P+F4fj/heH4/8Hw/P8AAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAwvH8/8Lx/P+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji",
  "+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I4vn/iOL5/4ji+f+I",
  "4vn/iOL5/4ji+f/C8fz/wvH8/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADD8fz/w/H8/8Px/P/D8fz/",
  "w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8",
  "/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P/D8fz/w/H8/8Px/P8AAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAD8AAAAAD8AAPAAAAAADwAA4AAAAAAHAADAAAAAAAMAAIAAAAAAAQAAgAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAAAAAEAAIAAAAAAAQAAwAAAAAADAADgAAAAAAcAAPAAAAAA",
  "DwAA/AAAAAA/AAA=",
].join("");

export const YELLOW_FAVICON_ICO_DATA_URL = `data:image/x-icon;base64,${YELLOW_FAVICON_ICO_BASE64}`;

export const YELLOW_FAVICON_ICO_BYTES = /* @__PURE__ */ Uint8Array.from(
  atob(YELLOW_FAVICON_ICO_BASE64),
  (character) => character.charCodeAt(0),
);

/**
 * The Yellow favicon as one PNG: the set's pixel/fav-32.png (32x32, the .ico's
 * 32 frame), embedded byte for byte. `/favicon.png` answers with it, and the
 * Inbox draws its tab-count badge over it.
 * Source SHA-256: 22f9b788ee9ce33caf76521b7c1e8962b82964805c54cbc139b072e7b2ba73db
 */
export const YELLOW_FAVICON_PNG_BASE64 = /* @__PURE__ */ [
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACaUlEQVR4AcXBT2tUVxzH4c8tZ63pTgaVdCG4cGEF0xhBJDTaTdFQ",
  "UbJo8FX4InwBriVZiChEcKEmJdQyjknFZCOhu4YoWYiY+Idrjvec39c54oHhMgoBk/s8BTVhc17sIDcwWtCj4Iuw+ZfoCm//ZSe5",
  "PUMkbuDXgq6CrrAxp/B2gd3k9gzjfhwrHF3Vmza7rXrTJimq1/cUNh/RBDdwEldtPKQp1cZDHIo0yUmBJjkUaZKTAnVn/vyHnTA7",
  "fYo6h0XqynKLzp1LfE8j52+CReqcFMiO/f6AZPn+BKaPfE/tmXF+/u0GydLds2QORbKy3OIzq8guX3lGr+tXj/Atl688o9f1q0fI",
  "ynKLzxTJnBTIyvIDieTJOovLvJgcZP/UKol0iOTgL1P0WlucJOksLvNicpD9U6sk0iGysvxAIgUyJxlZNJHIAtm79yV7r62QyQJJ",
  "NPG8c57kwMgdZIHk3fuSvddWyGSBLJpIJCP7QSZkQibMDDNDMaAYUAx4X+F9hfcV3lcoBlrHp1lrn0MmZGKtfY7W8WkUA95XeF/h",
  "fYX3FYoBxYBiwMwwM2RCJmTCSUZmJhIpkL18OkEvKWAmJKOXmZACL59O0EsKZGYikYyseL10UdS0TsywvnCBflrDt1l/PE4/rRMz",
  "rC9coJ/W8G3WH49T5ySjzkzsG7rF10hGP2Zi39AtvkYy6opXT/4QDXKS0SQnE01ykrFdSyOH6edY5z+2y5mM7Tr6aIV+TGybk4km",
  "OclokpOJJjnJaFJB19r8mGjAwdG5wtElGU0p+GJ1blTsosGx+YKugpr/Z0+LHfTTmb8LenwCIklvaPI6mmgAAAAASUVORK5CYII=",
].join("");

export const YELLOW_FAVICON_PNG_DATA_URL = `data:image/png;base64,${YELLOW_FAVICON_PNG_BASE64}`;

export const YELLOW_FAVICON_PNG_BYTES = /* @__PURE__ */ Uint8Array.from(
  atob(YELLOW_FAVICON_PNG_BASE64),
  (character) => character.charCodeAt(0),
);

/**
 * Exact historical pre-Totman dark-navy favicon SVG with gold highlight.
 * Byte-identical to the FAVICON_SVG that shipped at 5b91c543^.
 * No longer offered, and 'classic' is no longer a style (favicon-style.ts).
 * Kept exported so published @plannotator/core consumers keep the export.
 * Source SHA-256: 27d33cff3d4515801f48e1cbaceec777ba802a7d341b22b2c0444d82b303cb49
 */
export const CLASSIC_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#070b14"/>
  <rect x="12" y="28" width="40" height="14" rx="3" fill="#E0BA55" opacity="0.35"/>
  <text x="32" y="46" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-weight="800" font-size="42" fill="white">P</text>
</svg>`;

export const CLASSIC_FAVICON_DATA_URL = `data:image/svg+xml;base64,${/* @__PURE__ */ btoa(CLASSIC_FAVICON_SVG)}`;

/**
 * What a `<link rel="icon">` points at for a style: Glass and Yellow are their
 * .ico (the tab picks the 16 or 32 frame), Face is its PNG.
 */
const SQUID_ICO_BASE64 = /* @__PURE__ */ [
  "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",
  "pEEAAAAASUVORK5CYII=",
].join("");

const SQUID_PNG_BASE64 = /* @__PURE__ */ [
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAABmJLR0QA/wD/AP+gvaeTAAAEgElEQVRYhbWXW4xTZRDHf/O1BUp3",
  "F7mcM6ftAiYsGhITERJRYI0EjBrRJ+MbauL1QR+IPpD4oMRLNL4YlQefDDGEGI2XQNiFiKBoMBijQROjEgi4m7ZbdmO623Uv7Rkf",
  "2tWytN0WYZImc+b8Z+Z/vm/m+6bwP8TzvNWe5/X8nxjuSh1TqdQ659xJ59ypIAhuvdI4ciVOqroB6Aeuq5r+Au7N5XLftRur7RXw",
  "fX8jcKQmOVX9cPXdtSPgeV6viPQDnXVed4hIv+d5vdeEQBAEdzrn+oAO4EwdyFmgwzl3KJlM3nFVCXie12tmB4AE0Ack68C6ReQI",
  "0BGGYZ+qbr0qBBYvXrzIOddP5cvLZvZLVZ8tC8zsJyAEFgKfp9PppXPFj8wFmJiYmOzo6OgCNgNfiMiNQHcDeJnK9qwSkTcymcyh",
  "ueK33Iaq+jowCLxF45Uz4DkRWZTNZl9qJW7LRZjL5XaJSGYOHxGRgVaTt0UAwMw2twBr61Rs9yC6fS6Amc2JqZVoPeOSJUu6YrHY",
  "syLyYzabrS2klS3EXFX74HnePc65W6anp/eMjIwUZoObFWFEVX+ORqO9g4ODwwDV3t5mZoGIbKkhdNbMTjjnLgIHs9nscYB0Or20",
  "VCodz+Vya6l0yGVSdwWqUgYKpVKpBxgGEJH1ZrZLRAAmarBpEXnEzKDSKccBpqam1jjnRhslhyY1oKo+cDNwbsYWhmHtFiyo0efP",
  "KCJyQw3+HLDO87ygbQJm9hRwNpfLDdUE72+Er5GjM8rw8PAg8Ktz7rG2CYjI48DhWlsYhseoHDZNeFvfLNtXwKNtEejp6ZkPrACG",
  "LgE7t53mhSvA9ksMIoVKyJ75jRzqiu/7f4rIdCQSeRC4WCqVHhKR3VT2vtHKlYFJM3uxXC7vj8ViKTP7CJBcLle3hZsR2CEie2dh",
  "TlNpvQiVGzGs/qJAoapngDU1PqGZPTw0NLSvXp6Gt2GxWDzd1dV1zMwQkXPAPiAOrBWRg9UkPwAXgOVmdkBE1gHfAh9Qad2TYRju",
  "zOfzBxvlaXodj42NnY/H418CCefc08AmMzsB/A5sAN4FfgO2ichRM5sSkbuBtJntN7M38/l8venpX2m4BalUamEYhi+b2ZNUlnsQ",
  "eD8SiXxaLpe/AYqTk5OrRcTmzZt3BlgE9AIPAE8AHpVp+b1YLLZ7YGDg72ZELhNV/UxVx1X1neqM54Coqn6vqtO1I5fv+3dVbaeA",
  "GJVjfKuqvq2qRVX9sK3kyWRypaqGyWRyfa3d9/3nVdWCIHimDuGdqmqq+sIs+22qWgqCwGuXwPAss6jqhWZfEwTBx6qaqeM30ohA",
  "3X7OZDLngU9U9dVUKrUCwPd9H1hOpcIbyR4gmBlGgyC4XlVfA/Zls9l8E7/6kk6nu6l2Snd3d1xVR4Mg2NII7/v+JlUd479bNur7",
  "vjbL0bQNR0dHC1TP/kKhUEokElFgRyKR+CMej5fHx8fHAJYtW5bs7Oy8SUReAfYWi8WvqyHCYrFYbOFbWxff9zcGQXAfl84SMVW9",
  "v92/ZQD/AM0BbuQ6VK/3AAAAAElFTkSuQmCC",
].join("");

const SQUID_ICO_BYTES = /* @__PURE__ */ Uint8Array.from(atob(SQUID_ICO_BASE64), (c) => c.charCodeAt(0));
const SQUID_PNG_BYTES = /* @__PURE__ */ Uint8Array.from(atob(SQUID_PNG_BASE64), (c) => c.charCodeAt(0));
const SQUID_SVG_DATA_URL = `data:image/svg+xml,${/* @__PURE__ */ encodeURIComponent(SQUID_SVG)}`;

export function faviconDataUrl(style: FaviconStyle): string {
  if (style === 'squid') return SQUID_SVG_DATA_URL;
  if (style === 'yellow') return YELLOW_FAVICON_ICO_DATA_URL;
  if (style === 'totman') return FACE_FAVICON_PNG_DATA_URL;
  return FAVICON_ICO_DATA_URL;
}

/** A style's icon as one PNG (what `/favicon.png` serves); the Inbox draws its tab-count badge over it. */
export function faviconPngDataUrl(style: FaviconStyle): string {
  if (style === 'squid') return `data:image/png;base64,${SQUID_PNG_BASE64}`;
  if (style === 'yellow') return YELLOW_FAVICON_PNG_DATA_URL;
  if (style === 'totman') return FACE_FAVICON_PNG_DATA_URL;
  return FAVICON_PNG_DATA_URL;
}

/** What a `<link rel="icon">` declares for a style: its type, and the sizes it holds. */
export function faviconLinkType(style: FaviconStyle): { type: 'image/png' | 'image/x-icon' | 'image/svg+xml'; sizes: string } {
  if (style === 'squid') return { type: 'image/svg+xml', sizes: 'any' };
  if (style === 'totman') return { type: 'image/png', sizes: '64x64' };
  return { type: 'image/x-icon', sizes: FAVICON_ICO_SIZES };
}

/** The frames in the Glass and Yellow .ico files, as a `sizes` attribute. */
export const FAVICON_ICO_SIZES = '16x16 32x32 48x48';

/** What `/favicon.png` answers for a style (any value that is not a style answers the default). */
export function faviconBody(style: unknown): { body: Uint8Array<ArrayBuffer>; contentType: 'image/png' } {
  if (style === 'yellow') return { body: YELLOW_FAVICON_PNG_BYTES, contentType: 'image/png' };
  if (style === 'totman') return { body: FACE_FAVICON_PNG_BYTES, contentType: 'image/png' };
  return { body: style === 'glass' ? FAVICON_PNG_BYTES : SQUID_PNG_BYTES, contentType: 'image/png' };
}

/**
 * What `/favicon.ico` answers for a style, the URL every app page links first:
 * Glass and Yellow are their .ico; Face has no .ico, so its PNG (a browser reads an
 * icon by its bytes and Content-Type, not by the URL's extension).
 */
export function faviconIcoBody(style: unknown): { body: Uint8Array<ArrayBuffer>; contentType: 'image/png' | 'image/x-icon' } {
  if (style === 'yellow') return { body: YELLOW_FAVICON_ICO_BYTES, contentType: 'image/x-icon' };
  if (style === 'totman') return faviconBody(style);
  return { body: style === 'glass' ? FAVICON_ICO_BYTES : SQUID_ICO_BYTES, contentType: 'image/x-icon' };
}
