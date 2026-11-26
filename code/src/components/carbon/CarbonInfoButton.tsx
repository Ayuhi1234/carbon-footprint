import React, { useState } from 'react';
import { View, Text, TouchableOpacity, Modal, Platform } from 'react-native';
import { CircleHelp, X } from 'lucide-react-native';
import { useTheme, makeStyles } from '../../theme';

// The (?) button on the carbon screens and cards (KAR-586). It opens a short,
// beginner-friendly "What is a carbon footprint?" note. It works without logging in,
// and opening or closing it doesn't change anything on the screen behind it.
// Same pop-up look as Set goal: a centred box on web, a bottom sheet on phones.
export function CarbonInfoButton({ size = 20, color = 'white', style }: { size?: number; color?: string; style?: any }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <TouchableOpacity
        onPress={() => setOpen(true)}
        style={[styles.btn, style]}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel="What is a carbon footprint?"
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <CircleHelp size={size} color={color} />
      </TouchableOpacity>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={() => setOpen(false)}>
          <TouchableOpacity style={styles.sheet} activeOpacity={1}>
            <View style={styles.titleRow}>
              <Text style={styles.title} accessibilityRole="header">What is a carbon footprint? 🌍</Text>
              <TouchableOpacity onPress={() => setOpen(false)} accessibilityRole="button" accessibilityLabel="Close" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <X size={22} color={colors.textMuted} />
              </TouchableOpacity>
            </View>
            <Text style={styles.body}>Your carbon footprint is the total greenhouse gas emissions caused by your everyday activities.</Text>
            <Text style={styles.body}>From the way you travel and the food you eat, to the electricity you use, these choices add to your impact on the planet.</Text>
            <Text style={styles.body}>It's measured in <Text style={styles.strong}>kg CO₂e</Text> (carbon dioxide equivalent): one number that covers all the different greenhouse gases.</Text>
            <Text style={styles.body}>Find out where your emissions come from, and simple ways to reduce them.</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    </>
  );
}

const useStyles = makeStyles((c) => ({
  btn: { width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' },
  overlay: { flex: 1, backgroundColor: c.overlay, justifyContent: Platform.OS === 'web' ? 'center' : 'flex-end', alignItems: 'center', padding: Platform.OS === 'web' ? 20 : 0 },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    borderBottomLeftRadius: Platform.OS === 'web' ? 24 : 0, borderBottomRightRadius: Platform.OS === 'web' ? 24 : 0,
    padding: 22, paddingBottom: Platform.OS === 'web' ? 22 : 34, maxWidth: 560, width: '100%', alignSelf: 'center', gap: 10,
  },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 2 },
  title: { fontSize: 18, fontWeight: '900', color: c.text, flexShrink: 1 },
  body: { fontSize: 14, lineHeight: 21, color: c.textMuted, fontWeight: '600' },
  strong: { color: c.text, fontWeight: '800' },
}));
