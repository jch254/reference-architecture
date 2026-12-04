/**
 * @format
 */

import React from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { act } from 'react-test-renderer';
import Button from '../src/components/Button';
import ScreenLayout from '../src/components/ScreenLayout';
import Spacer from '../src/components/Spacer';
import Typography from '../src/components/Typography';
import { allText, getByTestId, press, render, type Tree } from './helpers';

/** The native view a Pressable renders, which carries the resolved props. */
function hostView(tree: Tree, testID: string) {
  return tree.root.find(
    node =>
      (node.type as unknown) === 'View' && node.props.testID === testID,
  );
}

function styleOf(node: { props: { style?: unknown } }): ViewStyle & TextStyle {
  return StyleSheet.flatten(node.props.style as ViewStyle & TextStyle);
}

describe('Button', () => {
  it('shows its title and calls onPress', async () => {
    const onPress = jest.fn();
    const tree = await render(
      <Button testID="go" title="Go" onPress={onPress} />,
    );

    expect(allText(tree)).toBe('Go');
    await press(tree, 'go');

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('is enabled and fully opaque by default', async () => {
    const tree = await render(
      <Button testID="go" title="Go" onPress={jest.fn()} />,
    );

    const view = hostView(tree, 'go');
    expect(view.props.accessibilityState?.disabled).toBeFalsy();
    expect(styleOf(view).opacity).toBeUndefined();
  });

  it('marks itself disabled for assistive tech and dims when disabled', async () => {
    const tree = await render(
      <Button testID="go" title="Go" onPress={jest.fn()} disabled />,
    );

    const view = hostView(tree, 'go');
    expect(view.props.accessibilityState).toMatchObject({ disabled: true });
    expect(styleOf(view).opacity).toBe(0.4);
    expect(getByTestId(tree, 'go').props.disabled).toBe(true);
  });

  it('responds to a native press only while enabled', async () => {
    // The Pressable wires presses through onClick on its native view.
    const nativePress = (tree: Tree) =>
      act(async () => {
        hostView(tree, 'go').props.onClick({ nativeEvent: {} });
      });

    const onEnabledPress = jest.fn();
    await nativePress(
      await render(<Button testID="go" title="Go" onPress={onEnabledPress} />),
    );
    expect(onEnabledPress).toHaveBeenCalledTimes(1);

    const onDisabledPress = jest.fn();
    await nativePress(
      await render(
        <Button testID="go" title="Go" onPress={onDisabledPress} disabled />,
      ),
    );
    expect(onDisabledPress).not.toHaveBeenCalled();
  });

  it('fills primary buttons and outlines secondary ones', async () => {
    const primary = await render(
      <Button testID="b" title="Save" onPress={jest.fn()} />,
    );
    const secondary = await render(
      <Button testID="b" title="Cancel" onPress={jest.fn()} variant="secondary" />,
    );

    expect(styleOf(hostView(primary, 'b'))).toMatchObject({
      backgroundColor: '#007AFF',
    });
    expect(styleOf(primary.root.findByType(Text)).color).toBe('#fff');

    expect(styleOf(hostView(secondary, 'b'))).toMatchObject({
      backgroundColor: 'transparent',
      borderColor: '#007AFF',
      borderWidth: 1,
    });
    expect(styleOf(secondary.root.findByType(Text)).color).toBe('#007AFF');
  });
});

describe('Typography', () => {
  it('uses the body style by default and scales by variant', async () => {
    const tree = await render(
      <>
        <Typography testID="body">Body</Typography>
        <Typography testID="title" variant="title">
          Title
        </Typography>
        <Typography testID="caption" variant="caption">
          Caption
        </Typography>
      </>,
    );

    const size = (id: string) =>
      StyleSheet.flatten(
        tree.root.find(
          n => (n.type as unknown) === 'Text' && n.props.testID === id,
        ).props.style,
      ).fontSize;
    expect(size('body')).toBe(16);
    expect(size('title')).toBe(24);
    expect(size('caption')).toBe(12);
  });

  it('lets a caller style override the variant and passes Text props through', async () => {
    const tree = await render(
      <Typography testID="t" style={{ fontSize: 40 }} numberOfLines={1}>
        Hello
      </Typography>,
    );

    const text = tree.root.find(
      n => (n.type as unknown) === 'Text' && n.props.testID === 't',
    );
    expect(StyleSheet.flatten(text.props.style)).toMatchObject({
      fontSize: 40,
      color: '#333',
    });
    expect(text.props.numberOfLines).toBe(1);
    expect(allText(tree)).toBe('Hello');
  });
});

describe('Spacer', () => {
  it('defaults to 16 points and accepts a size', async () => {
    const tree = await render(
      <>
        <Spacer />
        <Spacer size={4} />
      </>,
    );

    const heights = tree.root
      .findAll(n => (n.type as unknown) === 'View')
      .map(n => styleOf(n).height);
    expect(heights).toEqual([16, 4]);
  });
});

describe('ScreenLayout', () => {
  it('scrolls by default with 16 points of padding and the refresh control', async () => {
    const refreshControl = (
      <RefreshControl refreshing={false} onRefresh={jest.fn()} />
    );
    const tree = await render(
      <ScreenLayout refreshControl={refreshControl}>
        <Text>Content</Text>
      </ScreenLayout>,
    );

    const scroll = tree.root.findByType(ScrollView);
    expect(StyleSheet.flatten(scroll.props.contentContainerStyle)).toMatchObject(
      { padding: 16, flexGrow: 1 },
    );
    expect(scroll.props.refreshControl).toBe(refreshControl);
    expect(allText(tree)).toBe('Content');
  });

  it('renders a plain padded view when scrolling is off', async () => {
    const tree = await render(
      <ScreenLayout scroll={false} padding={0}>
        <Text>Content</Text>
      </ScreenLayout>,
    );

    expect(tree.root.findAllByType(ScrollView)).toHaveLength(0);
    expect(allText(tree)).toBe('Content');
    const padded = tree.root
      .findAll(n => (n.type as unknown) === 'View')
      .map(styleOf)
      .filter(style => style.padding === 0);
    expect(padded).toEqual([{ flex: 1, padding: 0 }]);
  });
});
