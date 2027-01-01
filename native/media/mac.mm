#import <AppKit/AppKit.h>
#import <MediaPlayer/MediaPlayer.h>
#include "bridge.h"

static NSMutableArray* handlers;
static void bindCommand(MPRemoteCommand* remote, const char* action) {
  remote.enabled = YES;
  id token = [remote addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent*) {
    command(action);
    return MPRemoteCommandHandlerStatusSuccess;
  }];
  [handlers addObject:@[remote, token]];
}
static void start(void*) {
  handlers = [NSMutableArray array];
  MPRemoteCommandCenter* center = MPRemoteCommandCenter.sharedCommandCenter;
  bindCommand(center.playCommand, "play");
  bindCommand(center.pauseCommand, "pause");
  bindCommand(center.togglePlayPauseCommand, "toggle");
}
static void publish(const std::string& title, const std::string& artist, bool paused, void* bytes, size_t size) {
  MPNowPlayingInfoCenter* center = MPNowPlayingInfoCenter.defaultCenter;
  NSMutableDictionary* info = [@{
    MPMediaItemPropertyTitle: @(title.c_str()),
    MPMediaItemPropertyArtist: @(artist.c_str()),
    MPNowPlayingInfoPropertyPlaybackRate: @(paused ? 0.0 : 1.0)
  } mutableCopy];
  if (size) {
    NSImage* image = [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:size]];
    if (image) info[MPMediaItemPropertyArtwork] = [[MPMediaItemArtwork alloc]
      initWithBoundsSize:image.size requestHandler:^NSImage*(CGSize) { return image; }];
  }
  center.nowPlayingInfo = info;
  center.playbackState = paused ? MPNowPlayingPlaybackStatePaused : MPNowPlayingPlaybackStatePlaying;
}
static void stop() {
  if (!handlers) return;
  for (NSArray* pair in handlers) [(MPRemoteCommand*)pair[0] removeTarget:pair[1]];
  handlers = nil;
  MPNowPlayingInfoCenter.defaultCenter.playbackState = MPNowPlayingPlaybackStateStopped;
  MPNowPlayingInfoCenter.defaultCenter.nowPlayingInfo = nil;
}
