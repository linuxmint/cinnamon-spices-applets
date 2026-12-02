var main;
/******/ (() => { // webpackBootstrap
/******/ 	"use strict";
/******/ 	// The require scope
/******/ 	var __webpack_require__ = {};
/******/ 	
/************************************************************************/
/******/ 	/* webpack/runtime/define property getters */
/******/ 	(() => {
/******/ 		// define getter functions for harmony exports
/******/ 		__webpack_require__.d = (exports, definition) => {
/******/ 			for(var key in definition) {
/******/ 				if(__webpack_require__.o(definition, key) && !__webpack_require__.o(exports, key)) {
/******/ 					Object.defineProperty(exports, key, { enumerable: true, get: definition[key] });
/******/ 				}
/******/ 			}
/******/ 		};
/******/ 	})();
/******/ 	
/******/ 	/* webpack/runtime/hasOwnProperty shorthand */
/******/ 	(() => {
/******/ 		__webpack_require__.o = (obj, prop) => (Object.prototype.hasOwnProperty.call(obj, prop))
/******/ 	})();
/******/ 	
/************************************************************************/
var __webpack_exports__ = {};
// This entry need to be wrapped in an IIFE because it declares 'main' on top-level, which conflicts with the current library output.
(() => {
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "main": () => (/* binding */ main)
/* harmony export */ });
const Extension = imports.ui.extension;
function loadWeatherApplet() {
    if (typeof Extension.getCurrentExtension === "function") {
        const extension = Extension.getCurrentExtension();
        if (extension && extension.imports) {
            return extension.imports["weather-applet"].weatherApplet;
        }
    }
    return require("./weather-applet").weatherApplet;
}
const weatherApplet = loadWeatherApplet();
function main(metadata, orientation, panelHeight, instanceId) {
    return weatherApplet.main(metadata, orientation, panelHeight, instanceId);
}

})();

main = __webpack_exports__.main;
/******/ })()
;