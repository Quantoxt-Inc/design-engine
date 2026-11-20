---
version: alpha
name: bad-test-analysis
description: A minimal fixture proving the validator rejects invented values.
colors:
  primary: "#2f7bf2"
  ink: "#111111"
  canvas: "#ffffff"
  on-light: "#ffffff"
  invented: "#ff0000"
typography:
  display:
    fontFamily: "MadeUp Sans, sans-serif"
    fontSize: 48px
    fontWeight: 500
    lineHeight: 1.17
  button:
    fontFamily: "Test Sans, sans-serif"
    fontSize: 17px
    fontWeight: 500
    lineHeight: 1.5
rounded:
  sm: 4px
  md: 8px
  pill: 9999px
spacing:
  xs: 8px
  md: 16px
  lg: 24px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-light}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 16px 24px
motion:
  entrance: cubic-bezier(0.9, 0.9, 0.9, 0.9)
  entrance-duration: 900ms
  hover: ease-out
  hover-duration: 200ms
---

## Overview

A tiny page with a white canvas and dark ink type, one blue action colour.

## Colors

- **Primary** (`{colors.primary}`): the single action colour.
- **Ink** (`{colors.ink}`): body type. **Canvas** (`{colors.canvas}`): the page surface.

## Motion

Entrances run under a second with an expo-like timing; hovers are quick.
