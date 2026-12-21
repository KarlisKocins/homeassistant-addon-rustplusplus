/*
    Where a message the bot would write in the in-game team chat goes.

    With rustplus_browser (only the official Rust+ web app) the bot writes nothing in the in-game
    team chat, as Rust+ Desktop 13 does to stay within Facepunch's official API rules. People can
    still use in-game commands:
      - an answer to an in-game command (!pop, !time, a switch command, ...) goes to the Discord
        team chat channel instead,
      - other automated messages (alerts the bot would also post in game) are not sent: they
        already reach Discord through their own channels,
      - a message typed in the Discord team chat channel is not passed on to the game either.
    Without the option nothing changes: everything goes to the game.

    In-game commands run inside runAsCommand(), so any message sent while handling one, also from
    a device handler or a timer the command started, counts as its answer.
*/

const { AsyncLocalStorage } = require('node:async_hooks');

const commandContext = new AsyncLocalStorage();

function runAsCommand(info, fn) {
    return commandContext.run(info || {}, fn);
}

function currentCommand() {
    return commandContext.getStore() || null;
}

/* 'game' | 'discord' | 'drop' */
function route({ webAppOnly, fromPerson = false, command = currentCommand() }) {
    if (!webAppOnly) return 'game';
    if (fromPerson) return 'drop';
    return command ? 'discord' : 'drop';
}

module.exports = { runAsCommand, currentCommand, route };
