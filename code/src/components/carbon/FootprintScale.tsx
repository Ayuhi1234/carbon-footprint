import React, { useState } from 'react';
import { View, Text, StyleSheet, LayoutChangeEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Leaf } from 'lucide-react-native';
import { FOOTPRINT_SCALE, footprintLevel, footprintScalePosition, formatKg } from '../../utils/carbon';
import { DecimalText } from './DecimalText';

// "Your Carbon Footprint Level" (KAR-860): a green, yellow and red bar with a marker at
// the user's monthly footprint, its value in a tag above the marker, and each level's
// name and range below. The limits are the backend's (FOOTPRINT_SCALE in utils/carbon),
// and the highlighted level is the result's own band, so the scale and the
// "Low footprint" label always agree. Drawn in white for dark green cards.
//
// layout "stacked": the title above the bar (Home "Your impact" card, My carbon footprint).
// layout "boxed": its own dark green box, the title on the left beside the bar when there is
// room, above it on a phone (the result card after an assessment, which can be light).
// Sizes follow the scale's own width, so it fits a phone, a tablet and the website alike.
const MARKER = 22;

export function FootprintScale({ kgPerMonth, category, layout = 'stacked' }: {
  kgPerMonth: number;
  category?: string | null;
  layout?: 'stacked' | 'boxed';
}) {
  const [width, setWidth] = useState(0);
  const [barW, setBarW] = useState(0);
  const [tagW, setTagW] = useState(0);
  const compact = width > 0 && width < 420;
  const titleBeside = layout === 'boxed' && width >= 560;

  const level = footprintLevel(kgPerMonth, category);
  const current = FOOTPRINT_SCALE[level];
  const value = formatKg(Math.round(kgPerMonth * 10) / 10);
  const x = footprintScalePosition(kgPerMonth, level) * barW;
  const markerLeft = Math.min(Math.max(x - MARKER / 2, 0), Math.max(barW - MARKER, 0));
  // The tag is centred over the marker but never runs past either end of the bar;
  // its little pointer stays over the marker.
  const tagLeft = Math.min(Math.max(x - tagW / 2, 0), Math.max(barW - tagW, 0));
  const pointerLeft = Math.min(Math.max(x - tagLeft - 6, 10), Math.max(tagW - 22, 10));

  const title = (
    <Text style={[styles.title, compact && styles.titleCompact, titleBeside && styles.titleBeside]}>
      Your Carbon Footprint Level
    </Text>
  );

  const scale = (
    <View style={{ flex: titleBeside ? 1 : undefined, minWidth: 0 }}>
      {/* Tag with the value, above the marker */}
      <View style={{ height: compact ? 38 : 44 }}>
        {barW > 0 && (
          <View
            style={[styles.tag, { left: tagLeft, backgroundColor: current.tint, opacity: tagW ? 1 : 0 }]}
            onLayout={(e: LayoutChangeEvent) => setTagW(e.nativeEvent.layout.width)}
          >
            <DecimalText style={[styles.tagText, compact && { fontSize: 12 }]} numberOfLines={1}>{`${value} kg CO₂e`}</DecimalText>
            <View style={[styles.pointer, { left: pointerLeft, backgroundColor: current.tint }]} />
          </View>
        )}
      </View>

      {/* The bar and the marker */}
      <View style={styles.barArea} onLayout={(e: LayoutChangeEvent) => setBarW(e.nativeEvent.layout.width)}>
        <LinearGradient
          colors={['#86efac', '#4ade80', '#22c55e', '#facc15', '#fcd34d', '#f87171', '#ef4444']}
          locations={[0, 0.18, 0.3, 0.37, 0.63, 0.7, 1]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={[styles.bar, compact && styles.barCompact]}
        />
        {barW > 0 && <View style={[styles.marker, { left: markerLeft, backgroundColor: current.color }]} />}
      </View>

      {/* Each level's name and range, the user's level brighter */}
      <View style={styles.labels}>
        {FOOTPRINT_SCALE.map((l, i) => (
          <React.Fragment key={l.key}>
            {i > 0 && <View style={styles.labelDivider} />}
            <View style={[styles.labelCol, { opacity: i === level ? 1 : 0.72 }]}>
              <View style={styles.labelRow}>
                <Leaf size={compact ? 13 : 16} color={l.color} fill={l.color} />
                <Text style={[styles.levelText, compact && styles.levelTextCompact]}>{l.label}</Text>
              </View>
              <Text style={[styles.rangeText, compact && styles.rangeTextCompact]}>({l.range})</Text>
            </View>
          </React.Fragment>
        ))}
      </View>
    </View>
  );

  const label = `Your carbon footprint level: ${current.label}, ${value} kilograms CO2e a month. Low is under 300, medium 300 to 600, high over 600 kilograms a month.`;

  if (layout === 'boxed') {
    return (
      <LinearGradient
        colors={['#052e16', '#14532d']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.box, titleBeside && styles.boxRow]}
        onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
        accessible
        accessibilityLabel={label}
      >
        <View style={[styles.boxTitle, titleBeside && styles.boxTitleBeside]}>
          <Leaf size={titleBeside ? 30 : 18} color="#4ade80" fill="#4ade80" />
          {title}
        </View>
        {titleBeside && <View style={styles.boxDivider} />}
        {scale}
      </LinearGradient>
    );
  }

  return (
    <View style={styles.stacked} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} accessible accessibilityLabel={label}>
      {title}
      {scale}
    </View>
  );
}

const styles = StyleSheet.create({
  stacked: { width: '100%' },
  title: { color: 'white', fontSize: 18, fontWeight: '900', letterSpacing: -0.2 },
  titleCompact: { fontSize: 15 },
  titleBeside: { fontSize: 14, lineHeight: 19, maxWidth: 110 },
  tag: { position: 'absolute', top: 6, borderRadius: 100, paddingVertical: 5, paddingHorizontal: 12, borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)' },
  tagText: { color: '#052e16', fontSize: 13.5, fontWeight: '900' },
  pointer: { position: 'absolute', bottom: -6, width: 10, height: 10, transform: [{ rotate: '45deg' }], borderRightWidth: 2, borderBottomWidth: 2, borderColor: 'rgba(255,255,255,0.85)' },
  barArea: { height: MARKER, justifyContent: 'center' },
  bar: { height: 14, borderRadius: 7 },
  barCompact: { height: 11, borderRadius: 6 },
  marker: {
    position: 'absolute', top: 0, width: MARKER, height: MARKER, borderRadius: MARKER / 2,
    borderWidth: 4, borderColor: 'white',
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 3,
  },
  labels: { flexDirection: 'row', marginTop: 10 },
  labelCol: { flex: 1, alignItems: 'center', paddingHorizontal: 4 },
  labelDivider: { width: 1, backgroundColor: 'rgba(255,255,255,0.28)', marginVertical: 2 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  levelText: { color: 'white', fontSize: 16, fontWeight: '900' },
  levelTextCompact: { fontSize: 13 },
  rangeText: { color: 'rgba(255,255,255,0.88)', fontSize: 12, fontWeight: '600', marginTop: 3, textAlign: 'center' },
  rangeTextCompact: { fontSize: 10.5 },
  box: { alignSelf: 'stretch', borderRadius: 18, padding: 14, marginTop: 12, borderWidth: 1, borderColor: 'rgba(134,239,172,0.35)' },
  boxRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingHorizontal: 18 },
  boxTitle: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  boxTitleBeside: { marginBottom: 0 },
  boxDivider: { width: 1, alignSelf: 'stretch', backgroundColor: 'rgba(255,255,255,0.25)' },
});
