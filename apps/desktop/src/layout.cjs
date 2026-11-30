function fitBounds(bounds, area) {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.round(Math.min(area.x + area.width - width, Math.max(area.x, bounds.x))),
    y: Math.round(Math.min(area.y + area.height - height, Math.max(area.y, bounds.y))),
    width: Math.round(width), height: Math.round(height)
  };
}

function placeChat(pet, area) {
  const width = Math.min(384, area.width);
  const height = Math.min(500, area.height);
  const left = pet.x - width + 52;
  const right = pet.x + pet.width - 52;
  const above = pet.y + 48 - height;
  const below = pet.y + pet.height - 32;
  const horizontal = left >= area.x ? 'left' : 'right';
  const vertical = above >= area.y ? 'upper' : 'lower';
  const desired = { x: horizontal === 'left' ? left : right,
    y: vertical === 'upper' ? above : below, width, height };
  const bounds = fitBounds(desired, area);
  // 屏幕边缘夹取后不画误指向人物的尾尖。
  const anchor = bounds.x === desired.x && bounds.y === desired.y ? `${vertical}-${horizontal}` : 'side';
  return { bounds, anchor };
}

function placeReader(pet, area) {
  return fitBounds({ x: pet.x + pet.width / 2 - 380, y: pet.y + pet.height / 2 - 410,
    width: 760, height: 820 }, area);
}

function buildChatShape(bounds, anchor) {
  const { width, height } = bounds;
  const belowPet = anchor.startsWith('lower');
  const top = belowPet ? 24 : 12;
  const bottom = height - (belowPet ? 12 : 24);
  const radius = 19;
  const rectangles = [];
  for (let y = top; y < bottom; y += 1) {
    const distance = y < top + radius ? top + radius - y - 0.5 :
      y >= bottom - radius ? y + 0.5 - (bottom - radius) : 0;
    const inset = distance === 0 ? 0 : Math.floor(radius - Math.sqrt(radius * radius - distance * distance));
    rectangles.push({ x: 12 + inset, y, width: width - 24 - inset * 2, height: 1 });
  }
  if (anchor !== 'side') {
    const rightSide = anchor.endsWith('left');
    const tailX = rightSide ? width - 49 : 25;
    const tailY = anchor.startsWith('upper') ? bottom - 1 : top - 17;
    rectangles.push({ x: tailX, y: tailY, width: 24, height: 19 });
  }
  return rectangles;
}

function buildPetShape(pet, chat, chatShape) {
  const rectangles = [];
  for (let y = 0; y < pet.height; y += 1) {
    const screenY = pet.y + y;
    const spans = chatShape.filter(rectangle => screenY >= chat.y + rectangle.y &&
      screenY < chat.y + rectangle.y + rectangle.height).map(rectangle => ({
      left: Math.max(0, chat.x + rectangle.x - pet.x),
      right: Math.min(pet.width, chat.x + rectangle.x + rectangle.width - pet.x)
    })).filter(span => span.left < span.right).sort((a, b) => a.left - b.left);
    let x = 0;
    for (const span of spans) {
      if (span.left > x) rectangles.push({ x, y, width: span.left - x, height: 1 });
      x = Math.max(x, span.right);
    }
    if (x < pet.width) rectangles.push({ x, y, width: pet.width - x, height: 1 });
  }
  return rectangles;
}

module.exports = { fitBounds, placeChat, placeReader, buildChatShape, buildPetShape };
