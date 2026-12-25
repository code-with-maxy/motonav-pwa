import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'ai.fsminivnav.app',
  appName: 'FS Mini Nav',
  webDir: 'dist',
  plugins: {
    LocalNotifications: {
      // Show turn alerts as banners even while navigating in the foreground,
      // so iOS mirrors them to the paired watch over ANCS.
      presentationOptions: ['badge', 'sound', 'banner'],
    },
  },
};

export default config;
