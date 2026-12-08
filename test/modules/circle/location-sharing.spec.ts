import { describe, expect, it, vi } from 'vitest';
import {
  isValidCoordinatePair,
  normalizeLocationMetadata,
  parseCoordinatesOrMapUrl,
  searchLocationsCatalog,
} from '../../../src/modules/circle/utils/location-helper.js';
import { CircleService } from '../../../src/modules/circle/circle.service.js';

describe('Northstar Circle Global Location Sharing', () => {
  it('parses direct coordinate pairs and Google/OpenStreetMap URLs cleanly', () => {
    expect(parseCoordinatesOrMapUrl('28.6139, 77.2090')).toEqual({
      lat: 28.6139,
      lng: 77.209,
    });
    expect(
      parseCoordinatesOrMapUrl('https://www.google.com/maps?q=19.0760,72.8777'),
    ).toEqual({ lat: 19.076, lng: 72.8777 });
    expect(
      parseCoordinatesOrMapUrl(
        'https://www.google.com/maps/place/Bengaluru/@12.9716,77.5946,15z',
      ),
    ).toEqual({ lat: 12.9716, lng: 77.5946 });
    expect(
      parseCoordinatesOrMapUrl(
        'https://www.openstreetmap.org/#map=16/51.5074/-0.1278',
      ),
    ).toEqual({ lat: 51.5074, lng: -0.1278 });
    expect(parseCoordinatesOrMapUrl('95.0, 210.0')).toBeNull();
    expect(isValidCoordinatePair(-90, 180)).toBe(true);
    expect(isValidCoordinatePair(91, 0)).toBe(false);
  });

  it('matches landmark search locally even without external network access', async () => {
    const results = await searchLocationsCatalog('Library', 5);
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].label).toContain('Library');
    expect(results[0].mapUrl).toContain('https://www.google.com/maps?q=');
  });

  it('sends location to both current channel and direct recipients while opening DMs', async () => {
    const createdMsgs: any[] = [];
    const emitted: any[] = [];

    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          fullName: 'Rohan Bhandari',
          email: 'rohan@iiitnr.edu.in',
        }),
      },
      chatMessage: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'msg_src',
          channelId: 'ch_1',
          content: 'India Gate',
          messageType: 'LOCATION',
          metadata: {
            kind: 'LOCATION',
            label: 'India Gate',
            lat: 28.6129,
            lng: 77.2295,
          },
          isDeleted: false,
        }),
      },
    } as any;

    const chatService = {
      assertChannelAccess: vi.fn().mockResolvedValue(true),
      startDirectChat: vi.fn().mockResolvedValue({ id: 'dm_user_2' }),
      createMessage: vi.fn().mockImplementation(async (input) => {
        const msg = { id: `m_${createdMsgs.length + 1}`, ...input };
        createdMsgs.push(msg);
        return msg;
      }),
    } as any;

    const chatGateway = {
      emitToChannel: vi.fn((channelId, evt, payload) => {
        emitted.push({ channelId, evt, payload });
      }),
    } as any;

    const service = new CircleService(prisma, chatService, chatGateway);

    const res = await service.sendLocationShare('user_1', {
      label: 'My Live Spot',
      address: 'Connaught Place, New Delhi',
      lat: 28.6315,
      lng: 77.2167,
      isLive: true,
      accuracyMeters: 12,
      channelId: 'ch_existing',
      recipientUserIds: ['user_2'],
    });

    expect(res.sentCount).toBe(2);
    expect(res.location.kind).toBe('LOCATION');
    expect(res.location.isLive).toBe(true);
    expect(res.location.accuracyMeters).toBe(12);
    expect(res.location.mapUrl).toBe('https://www.google.com/maps?q=28.6315,77.2167');
    expect(chatService.startDirectChat).toHaveBeenCalledWith('user_1', {
      targetUserId: 'user_2',
    });
    expect(createdMsgs).toHaveLength(2);
    expect(createdMsgs[0].messageType).toBe('LOCATION');
    expect(emitted).toHaveLength(2);

    // Verify forwardMessage preserves LOCATION messageType & metadata
    const forwarded = await service.forwardMessage('user_1', 'msg_src', 'dm_user_2');
    expect(forwarded.messageType).toBe('LOCATION');
    expect(forwarded.metadata).toMatchObject({
      kind: 'LOCATION',
      label: 'India Gate',
    });

    const norm = normalizeLocationMetadata({
      lat: 21.1285,
      lng: 81.7662,
      isLive: false,
    });
    expect(norm.label).toBe('Pinned Location');
  });
});
