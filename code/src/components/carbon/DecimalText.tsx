import React from 'react';
import { StyleSheet, Text, TextProps } from 'react-native';

// A Text for carbon values that leaves a little room around the decimal point, so
// "278.3" doesn't look like "2783" in a bold, tightly spaced number (KAR-1079).
// No character is added: the digit before the point and the point itself get extra
// letter spacing, so the value, copying and screen readers stay exactly the same.
// Only the first decimal point is spaced ("1,234.5 kg", "about 278.3 kg a month").
export function DecimalText({ children, style, ...rest }: TextProps) {
  const parts = React.Children.toArray(children);
  const text = parts.every((p) => typeof p === 'string' || typeof p === 'number') ? parts.join('') : null;
  const at = text ? text.search(/\d\.\d/) : -1;
  if (text === null || at < 0) return <Text style={style} {...rest}>{children}</Text>;

  const flat = StyleSheet.flatten(style) || {};
  const fontSize = flat.fontSize ?? 14;
  // About 8% of the font size on top of the style's own spacing (3.5 px at 44 px).
  const gap = (flat.letterSpacing ?? 0) + Math.max(1, Math.round(fontSize * 0.08 * 10) / 10);

  return (
    <Text style={style} {...rest}>
      {text.slice(0, at)}
      <Text style={{ letterSpacing: gap }}>{text.slice(at, at + 2)}</Text>
      {text.slice(at + 2)}
    </Text>
  );
}
