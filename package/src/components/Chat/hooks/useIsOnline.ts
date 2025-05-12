import { useCallback, useEffect, useRef, useState } from 'react';

import NetInfo, { NetInfoSubscription } from '@react-native-community/netinfo';

import type { StreamChat, Event as StreamEvent } from 'stream-chat';

import { useAppStateListener } from '../../../hooks/useAppStateListener';
import { useIsMountedRef } from '../../../hooks/useIsMountedRef';

// Maximum time to wait for automatic reconnection before forcing a reconnect
const MAX_RECONNECT_TIMEOUT = 10000; // 10 seconds

/**
 * Disconnect the websocket connection when app goes to background,
 * and reconnect when app comes to foreground.
 * We do this to make sure the user receives push notifications when app is in the background.
 * You can't receive push notification until you have active websocket connection.
 */
export const useIsOnline = (client: StreamChat, closeConnectionOnBackground = true) => {
  const [isOnline, setIsOnline] = useState<boolean | null>(null);
  const [connectionRecovering, setConnectionRecovering] = useState(false);
  const isMounted = useIsMountedRef();
  const clientExists = !!client;
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastConnectionAttemptRef = useRef<number>(0);

  // Clear any existing reconnect timeout
  const clearReconnectTimeout = useCallback(() => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
  }, []);

  // Force reconnection if needed
  const forceReconnect = useCallback(() => {
    if (!clientExists || !client.userID) return;

    const now = Date.now();
    // Prevent multiple reconnection attempts in a short time
    if (now - lastConnectionAttemptRef.current < 5000) return;

    lastConnectionAttemptRef.current = now;
    
    // Close and reopen the connection to force a fresh connection
    client.closeConnection();
    setTimeout(() => {
      if (isMounted.current) {
        client.openConnection();
      }
    }, 500);
  }, [client, clientExists, isMounted]);

  const onBackground = useCallback(() => {
    if (!closeConnectionOnBackground || !clientExists) {
      return;
    }

    clearReconnectTimeout();
    client.closeConnection();
    setIsOnline(false);
  }, [clearReconnectTimeout, closeConnectionOnBackground, client, clientExists]);

  const onForeground = useCallback(() => {
    // If the user id is not set, we should not open the connection, as it will raise an unneeded error
    if (!clientExists || !client.userID) {
      return;
    }

    clearReconnectTimeout();
    client.openConnection();
    lastConnectionAttemptRef.current = Date.now();
  }, [client, clientExists, clearReconnectTimeout]);

  useAppStateListener(onForeground, onBackground);

  useEffect(() => {
    const handleChangedEvent = (event: StreamEvent) => {
      setConnectionRecovering(!event.online);
      setIsOnline(event.online || false);
      
      // If connection is lost, set up a timeout to force reconnection
      if (!event.online) {
        clearReconnectTimeout();
        reconnectTimeoutRef.current = setTimeout(() => {
          if (isMounted.current && !client.wsConnection?.isHealthy) {
            forceReconnect();
          }
        }, MAX_RECONNECT_TIMEOUT);
      } else {
        clearReconnectTimeout();
      }
    };

    const handleRecoveredEvent = () => {
      setConnectionRecovering(false);
      clearReconnectTimeout();
    };

    const notifyChatClient = (isConnected: boolean | null) => {
      if (client?.wsConnection && isConnected !== null) {
        if (isConnected) {
          client.wsConnection.onlineStatusChanged({
            type: 'online',
          } as Event);
        } else {
          client.wsConnection.onlineStatusChanged({
            type: 'offline',
          } as Event);
          
          // If connection is lost, set up a timeout to force reconnection
          clearReconnectTimeout();
          reconnectTimeoutRef.current = setTimeout(() => {
            if (isMounted.current && !client.wsConnection?.isHealthy) {
              forceReconnect();
            }
          }, MAX_RECONNECT_TIMEOUT);
        }
      }
    };

    let unsubscribeNetInfo: NetInfoSubscription;
    const setNetInfoListener = () => {
      unsubscribeNetInfo = NetInfo.addEventListener((netInfoState) => {
        if (!netInfoState && !client.wsConnection?.isHealthy) {
          setConnectionRecovering(true);
          setIsOnline(false);
        }
        const { isConnected, isInternetReachable } = netInfoState;
        const isNetworkAvailable = isInternetReachable !== null 
          ? isInternetReachable && isConnected 
          : isConnected;
        
        notifyChatClient(isNetworkAvailable);
        
        // If network is available but connection is not healthy, force reconnect
        if (isNetworkAvailable && client.userID && !client.wsConnection?.isHealthy) {
          const now = Date.now();
          // Only force reconnect if we haven't tried recently
          if (now - lastConnectionAttemptRef.current > 5000) {
            forceReconnect();
          }
        }
      });
    };

    const setInitialOnlineState = async () => {
      const { isConnected } = await NetInfo.fetch();
      if (isMounted.current) {
        setIsOnline(isConnected);
        notifyChatClient(isConnected);
      }
    };

    setInitialOnlineState();

    const chatListeners: Array<ReturnType<StreamChat['on']>> = [];

    if (client) {
      chatListeners.push(client.on('connection.changed', handleChangedEvent));
      chatListeners.push(client.on('connection.recovered', handleRecoveredEvent));
      setNetInfoListener();
    }

    return () => {
      chatListeners.forEach((listener) => listener.unsubscribe?.());
      unsubscribeNetInfo?.();
      clearReconnectTimeout();
    };
  }, [clientExists, clearReconnectTimeout, forceReconnect, isMounted, client]);

  return { connectionRecovering, isOnline };
};