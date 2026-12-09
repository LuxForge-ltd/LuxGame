# Changelog

What changed in LuxGame for the people who play and test it. Newest first.

## 0.0.5 - 2026-12-09

- The game now keeps statistics of play: what LuxBot was asked to do and how it went, every item gathered, made, used or moved, what was built, where LuxBot travelled, and how long players spent playing. Nothing about the game itself changes, and nothing is shown yet.
- Statistics never get in the way of playing: if the statistics database is down or slow, the game carries on and catches up later, and any gap is recorded.

## 0.0.4 - 2026-12-09

- The game and the simulation now run as two separate services. Updating only the look or the interface of the game no longer resets the world.
- If the simulation restarts, the game page stays up and reconnects on its own.

## 0.0.3 - 2026-12-09

- LuxBot now carries what it gathers in a 27-slot inventory, with stacks of up to 100. When it is full, gathering stops cleanly, records what was collected and moves on to the next instruction.
- Three storage boxes stand near the start. Walk LuxBot over to open one and move items by clicking, right-clicking, dragging or using the give and receive buttons. Split, all-but-one and lock help with finer control.
- Boxes can be renamed, given one of ten colours and limited to certain items.
- Items can be dropped on the ground as a pile and picked up again.
- A storage icon shows everything you own across LuxBot, boxes and the ground.
- Building and crafting use only what LuxBot is carrying.
- The interface has a new pixel-art look with a menu, LuxBot and storage buttons.

## 0.0.2 - 2026-12-09

- The test copy at luxgame.luxforge.dev now updates itself from the Dev branch whenever a change is merged.

## 0.0.1 - 2026-12-09

- LuxGame now runs outside Google AI Studio, on Windows, Linux and in a container, with the same look and play.
- The game can be deployed to LuxRail at luxgame.luxforge.dev, behind the LuxForge sign-in.
- The robot's instruction rules (five-second clicks up to a minute, the 24-hour queue, manual movement only when idle) are now checked automatically.
