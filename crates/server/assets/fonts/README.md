# Fonts of the social preview

The interface's two families, as TrueType files: the image renderer reads
neither WOFF nor WOFF2, the only formats of the web app's font packages.
Each is under the SIL Open Font License 1.1 (`*-OFL.txt`).

- Space Grotesk 400 and 500: `fonts/ttf/static/` of
  <https://github.com/floriankarsten/space-grotesk>.
- Space Grotesk 600: the same repository has no static 600, so it is an
  instance of its variable font `fonts/ttf/SpaceGrotesk[wght].ttf` at
  `wght=600` (`fonttools varLib.instancer`), renamed "Space Grotesk
  SemiBold".
- JetBrains Mono 400 and 700: `fonts/ttf/` of
  <https://github.com/JetBrains/JetBrainsMono>.

JetBrains Mono Bold declares a weight class of 558, not 700: asked for
700, the font database picks it as the nearest.
