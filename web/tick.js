// A clock for the help window, run as a worker. A browser slows down the timers of a window that is
// behind other windows; a worker's timer keeps its pace, so the window can keep an up-to-date picture
// of the screen while you are in your editor.
setInterval(() => postMessage(0), 500);
