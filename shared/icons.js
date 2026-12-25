import home from "./assets/ui/home.png";
import plugins from "./assets/ui/plugins.png";
import community from "./assets/ui/community.png";
import appearance from "./assets/ui/appearance.png";
import backup from "./assets/ui/backup.png";
import update from "./assets/ui/update.png";
import settings from "./assets/ui/settings.png";
import arrow from "./assets/ui/arrow.png";
import external from "./assets/ui/external.png";
import chevron from "./assets/ui/chevron.png";
import clock from "./assets/ui/clock.png";
import status from "./assets/ui/status.png";
import importIcon from "./assets/ui/import.png";
import copy from "./assets/ui/copy.png";

import ramp from "./assets/ui/ramp.png";
import glow from "./assets/ui/glow.png";

export const uiIcons = Object.freeze({ home, plugins, community, appearance, backup, update, settings, arrow, external, chevron, clock, status, import: importIcon, copy });
// White alpha masks. The screen tints them to draw gradients and glows, which React Native has no style for.
export const uiImages = Object.freeze({ ramp, glow });

