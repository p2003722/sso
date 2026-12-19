package service

import (
	"crypto/sha256"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
)

// Palette 定义几何拼接头像的高端莫兰迪配色组合 (含 5 个颜色)
type Palette []color.RGBA

// 精选 8 组极简、淡雅、低饱和度的顶级“盐系配色”(Salt-style Palettes) - 已拉开初始底色与形状的色差
var palettes = []Palette{
	// 0. 冰川冷翠 (Glacier Emerald) - 纯净而干净的冷淡绿与蓝
	{
		color.RGBA{245, 248, 247, 255}, // 背景 (冰川极浅青白)
		color.RGBA{190, 222, 212, 255}, // 主形状 1 (淡冷翠绿)
		color.RGBA{170, 202, 225, 255}, // 主形状 2 (静谧冰蓝)
		color.RGBA{74, 88, 92, 255},    // 细节 1 (灰泥褐五官)
		color.RGBA{240, 195, 190, 255}, // 细节 2 (温润柔粉点缀)
	},
	// 1. 晨曦燕麦 (Sunrise Oatmeal) - 柔和治愈的米黄茶系
	{
		color.RGBA{252, 250, 245, 255}, // 背景 (象牙乳白)
		color.RGBA{232, 218, 202, 255}, // 主形状 1 (浅烤燕麦)
		color.RGBA{206, 214, 224, 255}, // 主形状 2 (微凉冷灰蓝)
		color.RGBA{78, 80, 86, 255},    // 细节 1 (深碳灰五官)
		color.RGBA{210, 185, 160, 255}, // 细节 2 (香草暖茶点缀)
	},
	// 2. 樱落白茶 (Sakura White Tea) - 极具生机的优雅白茶与春日暮樱
	{
		color.RGBA{250, 248, 248, 255}, // 背景 (茶白)
		color.RGBA{242, 215, 213, 255}, // 主形状 1 (极淡暮樱粉)
		color.RGBA{213, 219, 219, 255}, // 主形状 2 (浅雾雨绿灰)
		color.RGBA{81, 74, 76, 255},    // 细节 1 (暖棕灰五官)
		color.RGBA{236, 175, 168, 255}, // 细节 2 (珊瑚粉橙点缀)
	},
	// 3. 蓝莓椰乳 (Blueberry Milk) - 微甜温柔的果系莫兰迪
	{
		color.RGBA{246, 247, 252, 255}, // 背景 (椰乳白)
		color.RGBA{191, 201, 227, 255}, // 主形状 1 (粉雾蓝莓)
		color.RGBA{222, 203, 198, 255}, // 主形状 2 (浅豆沙)
		color.RGBA{64, 74, 94, 255},    // 细节 1 (浆果深蓝五官)
		color.RGBA{245, 205, 175, 255}, // 细节 2 (杏肉橘点缀)
	},
	// 4. 浮星雨林 (Forest Mist) - 清晨林雾中的植物治愈色
	{
		color.RGBA{247, 249, 246, 255}, // 背景 (极浅茶绿底)
		color.RGBA{185, 206, 188, 255}, // 主形状 1 (雾气竹青)
		color.RGBA{205, 215, 230, 255}, // 主形状 2 (晴空淡蓝)
		color.RGBA{62, 78, 70, 255},    // 细节 1 (松针黛绿五官)
		color.RGBA{242, 225, 180, 255}, // 细节 2 (银杏淡黄点缀)
	},
	// 5. 晴空奶油 (Sky Cream) - 奶油太妃般的治愈色调
	{
		color.RGBA{253, 249, 242, 255}, // 背景 (奶油太妃白)
		color.RGBA{228, 205, 190, 255}, // 主形状 1 (奶茶驼色)
		color.RGBA{190, 215, 220, 255}, // 主形状 2 (空气苏打蓝)
		color.RGBA{84, 76, 70, 255},    // 细节 1 (栗壳深灰五官)
		color.RGBA{246, 186, 160, 255}, // 细节 2 (奶油柿子橘点缀)
	},
	// 6. 尤加利灰 (Eucalyptus Sea) - 高端极简灰绿与灰蓝
	{
		color.RGBA{245, 246, 248, 255}, // 背景 (迷雾冷灰)
		color.RGBA{178, 198, 191, 255}, // 主形状 1 (尤加利叶绿)
		color.RGBA{200, 205, 218, 255}, // 主形状 2 (雾霾灰蓝)
		color.RGBA{70, 80, 85, 255},    // 细节 1 (玄武岩灰五官)
		color.RGBA{230, 190, 198, 255}, // 细节 2 (雾粉点缀)
	},
	// 7. 浅咖麦田 (Mellow Barley) - 原木与麦田的温润大地色系
	{
		color.RGBA{251, 250, 246, 255}, // 背景 (香草麦秆黄白)
		color.RGBA{230, 214, 186, 255}, // 主形状 1 (淡金麦田)
		color.RGBA{212, 196, 186, 255}, // 主形状 2 (浅焙暖褐)
		color.RGBA{78, 70, 68, 255},    // 细节 1 (深咖啡褐五官)
		color.RGBA{172, 189, 170, 255}, // 细节 2 (原野柔绿点缀)
	},
}

// GenerateIdenticon 基于超采样算法生成高精度、完全铺满、平滑抗锯齿的包豪斯几何拼接头像 (PNG 格式)
func GenerateIdenticon(userID string, seed string) (string, error) {
	uploadDir := "./data/uploads"
	if err := os.MkdirAll(uploadDir, 0755); err != nil {
		return "", fmt.Errorf("create upload dir: %w", err)
	}

	// 1. 获取 Seed 的 SHA-256 哈希值
	hash := sha256.Sum256([]byte(seed))

	// 2. 派生风格模板与配色调色板 (全库强制走低饱和度盐系派生)
	styleIndex := int(hash[0]) % 4
	paletteIndex := int(hash[1]) % len(palettes)
	palette := palettes[paletteIndex]

	// 辅助偏移函数：在原 RGB 基础上根据哈希分量进行 [-12, +12] 的局部微调扰动，保证整体基调仍然是精美盐系
	shiftColor := func(c color.RGBA, h1, h2, h3 byte) color.RGBA {
		offsetR := (int(h1) % 25) - 12
		offsetG := (int(h2) % 25) - 12
		offsetB := (int(h3) % 25) - 12

		r := int(c.R) + offsetR
		g := int(c.G) + offsetG
		b := int(c.B) + offsetB

		if r < 0 { r = 0 } else if r > 255 { r = 255 }
		if g < 0 { g = 0 } else if g > 255 { g = 255 }
		if b < 0 { b = 0 } else if b > 255 { b = 255 }

		return color.RGBA{
			R: uint8(r),
			G: uint8(g),
			B: uint8(b),
			A: c.A,
		}
	}

	// 解构调色板颜色并进行基于哈希的局部轻微偏移，达成真正且安全的“千人千色”
	bgCol := shiftColor(palette[0], hash[2], hash[3], hash[4])
	col1  := shiftColor(palette[1], hash[5], hash[6], hash[7])
	col2  := shiftColor(palette[2], hash[8], hash[9], hash[10])
	col3  := shiftColor(palette[3], hash[11], hash[12], hash[13])
	col4  := shiftColor(palette[4], hash[14], hash[15], hash[16])

	// 防融色逻辑：检测主体形状与背景色是否过于接近。如果是，硬性调暗主体以拉开对比度 (色差阈值 75.0)
	adjustContrast := func(col, bg color.RGBA) color.RGBA {
		diff := math.Abs(float64(col.R)-float64(bg.R)) +
			math.Abs(float64(col.G)-float64(bg.G)) +
			math.Abs(float64(col.B)-float64(bg.B))
		if diff < 75.0 {
			// 调暗以拉开与极浅背景的对比
			r := int(col.R) - 35
			g := int(col.G) - 35
			b := int(col.B) - 35
			if r < 0 { r = 0 }
			if g < 0 { g = 0 }
			if b < 0 { b = 0 }
			return color.RGBA{uint8(r), uint8(g), uint8(b), col.A}
		}
		return col
	}

	col1 = adjustContrast(col1, bgCol)
	col2 = adjustContrast(col2, bgCol)

	// 3. 定义高清晰画布大小 420x420
	const imgSize = 420
	img := image.NewRGBA(image.Rect(0, 0, imgSize, imgSize))

	// 初始化背景色
	for y := 0; y < imgSize; y++ {
		for x := 0; x < imgSize; x++ {
			img.SetRGBA(x, y, bgCol)
		}
	}

	// 像素混合 (Alpha Blending)
	blendPixel := func(x, y int, src color.RGBA, alpha float64) {
		if alpha <= 0 {
			return
		}
		if alpha >= 1.0 && src.A == 255 {
			img.SetRGBA(x, y, src)
			return
		}

		original := img.RGBAAt(x, y)
		srcA := (float64(src.A) / 255.0) * alpha
		outA := srcA + (float64(original.A)/255.0)*(1.0-srcA)
		if outA == 0 {
			img.SetRGBA(x, y, color.RGBA{0, 0, 0, 0})
			return
		}

		outR := (float64(src.R)*srcA + float64(original.R)*(float64(original.A)/255.0)*(1.0-srcA)) / outA
		outG := (float64(src.G)*srcA + float64(original.G)*(float64(original.A)/255.0)*(1.0-srcA)) / outA
		outB := (float64(src.B)*srcA + float64(original.B)*(float64(original.A)/255.0)*(1.0-srcA)) / outA

		img.SetRGBA(x, y, color.RGBA{
			R: uint8(outR),
			G: uint8(outG),
			B: uint8(outB),
			A: uint8(outA * 255.0),
		})
	}

	// 统一的 4x4 (16倍) 超采样形状渲染器
	drawShape := func(minX, minY, maxX, maxY float64, col color.RGBA, inside func(x, y float64) bool) {
		startX := int(math.Floor(minX)) - 1
		startY := int(math.Floor(minY)) - 1
		endX := int(math.Ceil(maxX)) + 1
		endY := int(math.Ceil(maxY)) + 1

		if startX < 0 { startX = 0 }
		if startY < 0 { startY = 0 }
		if endX > imgSize { endX = imgSize }
		if endY > imgSize { endY = imgSize }

		offsets := []float64{-0.375, -0.125, 0.125, 0.375}

		for y := startY; y < endY; y++ {
			for x := startX; x < endX; x++ {
				count := 0
				for _, dy := range offsets {
					for _, dx := range offsets {
						px := float64(x) + 0.5 + dx
						py := float64(y) + 0.5 + dy
						if inside(px, py) {
							count++
						}
					}
				}
				if count > 0 {
					alpha := float64(count) / 16.0
					blendPixel(x, y, col, alpha)
				}
			}
		}
	}


	// 渲染不同风格
	switch styleIndex {
	case 0:
		// 风格 0：包豪斯立体分裂面孔 (Split Face) - 左圆右三角转180度左右贴着
		sign := func(p1x, p1y, p2x, p2y, p3x, p3y float64) float64 {
			return (p1x-p3x)*(p2y-p3y) - (p2x-p3x)*(p1y-p3y)
		}
		inTriangle := func(px, py, x1, y1, x2, y2, x3, y3 float64) bool {
			d1 := sign(px, py, x1, y1, x2, y2)
			d2 := sign(px, py, x2, y2, x3, y3)
			d3 := sign(px, py, x3, y3, x1, y1)
			hasNeg := (d1 < 0) || (d2 < 0) || (d3 < 0)
			hasPos := (d1 > 0) || (d2 > 0) || (d3 > 0)
			return !(hasNeg && hasPos)
		}

		// 1. 绘制左半脸 (Shape 1 - 圆角弧形) - col1
		faceCx, faceCy, faceR := 210.0, 220.0, 105.0
		drawShape(faceCx-faceR, faceCy-faceR, 210.0, faceCy+faceR, col1, func(px, py float64) bool {
			dx := px - faceCx
			dy := py - faceCy
			return dx*dx+dy*dy <= faceR*faceR && px <= 210.0
		})

		// 2. 绘制右半脸 (Shape 2 - 直角三角形转180度，直角边位于 x=210 中线无缝贴合) - col2
		tx1, ty1 := 210.0, 115.0
		tx2, ty2 := 210.0, 325.0
		tx3, ty3 := 315.0, 115.0
		drawShape(210.0, 115.0, 315.0, 325.0, col2, func(px, py float64) bool {
			return inTriangle(px, py, tx1, ty1, tx2, ty2, tx3, ty3) && px >= 210.0
		})

		// 3. 绘制左眼 (Detail 1) - 深色正圆小眼睛
		eye1Cx, eye1Cy, eye1R := 160.0, 200.0, 12.0
		drawShape(eye1Cx-eye1R, eye1Cy-eye1R, eye1Cx+eye1R, eye1Cy+eye1R, col3, func(px, py float64) bool {
			dx := px - eye1Cx
			dy := py - eye1Cy
			return dx*dx+dy*dy <= eye1R*eye1R
		})

		// 4. 绘制右眼 (Detail 2) - 几何空心圆环
		eye2Cx, eye2Cy, eye2ROuter, eye2RInner := 260.0, 200.0, 20.0, 8.0
		drawShape(eye2Cx-eye2ROuter, eye2Cy-eye2ROuter, eye2Cx+eye2ROuter, eye2Cy+eye2ROuter, col4, func(px, py float64) bool {
			dx := px - eye2Cx
			dy := py - eye2Cy
			d := dx*dx+dy*dy
			return d <= eye2ROuter*eye2ROuter && d >= eye2RInner*eye2RInner
		})

		// 5. 绘制中缝高耸白鼻梁 (Detail 2/白色)
		noseW, noseH := 12.0, 56.0
		drawShape(210.0-noseW/2, 185.0, 210.0+noseW/2, 185.0+noseH, color.RGBA{255, 255, 255, 255}, func(px, py float64) bool {
			return math.Abs(px-210.0) <= noseW/2 && py >= 185.0 && py <= (185.0+noseH)
		})

		// 6. 绘制嘴巴 (Detail 1) - 深色扁椭圆
		mouthCx, mouthCy, mouthA, mouthB := 210.0, 285.0, 22.0, 8.0
		drawShape(mouthCx-mouthA, mouthCy-mouthB, mouthCx+mouthA, mouthCy+mouthB, col3, func(px, py float64) bool {
			dx := px - mouthCx
			dy := py - mouthCy
			return (dx*dx)/(mouthA*mouthA)+(dy*dy)/(mouthB*mouthB) <= 1.0
		})



	case 1:
		// 风格 1：立体主义新月面孔 (图 2)
		// 1. 绘制左侧大蓝色新月 (Shape 1)
		crescentCx, crescentCy := 180.0, 220.0
		r1, r2 := 115.0, 105.0
		ox, oy := 30.0, 0.0
		drawShape(crescentCx-r1, crescentCy-r1, crescentCx+r1, crescentCy+r1, col1, func(px, py float64) bool {
			dx1 := px - crescentCx
			dy1 := py - crescentCy
			d1 := dx1*dx1+dy1*dy1 <= r1*r1

			dx2 := px - (crescentCx + ox)
			dy2 := py - (crescentCy + oy)
			d2 := dx2*dx2+dy2*dy2 <= r2*r2
			return d1 && !d2
		})

		// 2. 绘制中上部半圆帽子 (Shape 2)
		hatCx, hatCy, hatR := 245.0, 145.0, 62.0
		drawShape(hatCx-hatR, hatCy-hatR, hatCx+hatR, hatCy, col2, func(px, py float64) bool {
			dx := px - hatCx
			dy := py - hatCy
			return dx*dx+dy*dy <= hatR*hatR && dy <= 0
		})

		// 3. 绘制 L 鼻折线 (Detail 2)
		noseW := 12.0
		drawShape(225.0-noseW/2, 160.0, 255.0, 240.0+noseW/2, col4, func(px, py float64) bool {
			insideVert := math.Abs(px-225.0) <= noseW/2 && py >= 160.0 && py <= 240.0
			insideHoriz := math.Abs(py-234.0) <= noseW/2 && px >= 225.0 && px <= 255.0
			return insideVert || insideHoriz
		})

		// 4. 不对称眼睛 (Detail 1) - 右眼稍微靠左，靠近鼻子
		eye1Cx, eye1Cy, eye1R := 175.0, 195.0, 13.0
		drawShape(eye1Cx-eye1R, eye1Cy-eye1R, eye1Cx+eye1R, eye1Cy+eye1R, col3, func(px, py float64) bool {
			dx := px - eye1Cx
			dy := py - eye1Cy
			return dx*dx+dy*dy <= eye1R*eye1R
		})
		eye2Cx, eye2Cy, eye2R := 275.0, 195.0, 10.0
		drawShape(eye2Cx-eye2R, eye2Cy-eye2R, eye2Cx+eye2R, eye2Cy+eye2R, col3, func(px, py float64) bool {
			dx := px - eye2Cx
			dy := py - eye2Cy
			return dx*dx+dy*dy <= eye2R*eye2R
		})

		// 5. 右下角红棕色扁三角形 (Detail 2) - 优化顶点比例
		x1, y1 := 295.0, 240.0
		x2, y2 := 325.0, 300.0
		x3, y3 := 255.0, 300.0
		sign := func(p1x, p1y, p2x, p2y, p3x, p3y float64) float64 {
			return (p1x-p3x)*(p2y-p3y) - (p2x-p3x)*(p1y-p3y)
		}
		drawShape(255, 240, 325, 300, col4, func(px, py float64) bool {
			d1 := sign(px, py, x1, y1, x2, y2)
			d2 := sign(px, py, x2, y2, x3, y3)
			d3 := sign(px, py, x3, y3, x1, y1)
			hasNeg := (d1 < 0) || (d2 < 0) || (d3 < 0)
			hasPos := (d1 > 0) || (d2 > 0) || (d3 > 0)
			return !(hasNeg && hasPos)
		})

	case 2:
		// 风格 2：毕加索侧脸几何拼贴 (图 3 - 盐系侧脸拼接)
		// 1. 左侧立直莫兰迪绿矩形 (Shape 1)
		rectCx, rectCy, rectW, rectH := 160.0, 220.0, 80.0, 240.0
		drawShape(rectCx-rectW/2, rectCy-rectH/2, rectCx+rectW/2, rectCy+rectH/2, col1, func(px, py float64) bool {
			return math.Abs(px-rectCx) <= rectW/2 && math.Abs(py-rectCy) <= rectH/2
		})

		// 2. 右侧大珊瑚红半圆 (Shape 2)
		faceCx, faceCy, faceR := 200.0, 220.0, 120.0
		drawShape(faceCx-faceR, faceCy-faceR, faceCx+faceR, faceCy+faceR, col2, func(px, py float64) bool {
			dx := px - faceCx
			dy := py - faceCy
			return dx*dx+dy*dy <= faceR*faceR && dx >= 0
		})

		// 3. 侧面三角形鼻子 (Detail 1，深灰) - 左突直角三角形
		tx1, ty1 := 200.0, 180.0
		tx2, ty2 := 200.0, 240.0
		tx3, ty3 := 160.0, 240.0
		signTri := func(p1x, p1y, p2x, p2y, p3x, p3y float64) float64 {
			return (p1x-p3x)*(p2y-p3y) - (p2x-p3x)*(p1y-p3y)
		}
		drawShape(160, 180, 200, 240, col3, func(px, py float64) bool {
			d1 := signTri(px, py, tx1, ty1, tx2, ty2)
			d2 := signTri(px, py, tx2, ty2, tx3, ty3)
			d3 := signTri(px, py, tx3, ty3, tx1, ty1)
			hasNeg := (d1 < 0) || (d2 < 0) || (d3 < 0)
			hasPos := (d1 > 0) || (d2 > 0) || (d3 > 0)
			return !(hasNeg && hasPos)
		})

		// 4. 右半圆内的大眼睛 (Detail 2 亮黄圆环 + Detail 1 深灰瞳孔)
		eyeCx, eyeCy, eyeR1, eyeR2 := 250.0, 180.0, 24.0, 12.0
		drawShape(eyeCx-eyeR1, eyeCy-eyeR1, eyeCx+eyeR1, eyeCy+eyeR1, col4, func(px, py float64) bool {
			dx := px - eyeCx
			dy := py - eyeCy
			dOuter := dx*dx+dy*dy <= eyeR1*eyeR1
			dInner := dx*dx+dy*dy <= eyeR2*eyeR2
			return dOuter && !dInner
		})
		pupilR := 6.0
		drawShape(eyeCx-pupilR, eyeCy-pupilR, eyeCx+pupilR, eyeCy+pupilR, col3, func(px, py float64) bool {
			dx := px - eyeCx
			dy := py - eyeCy
			return dx*dx+dy*dy <= pupilR*pupilR
		})

		// 5. 左侧橘色腮红圆点 (使用 col4 微调色)
		blushCol := color.RGBA{col4.R, col4.G, col4.B, 255}
		drawShape(120.0-20.0, 260.0-20.0, 120.0+20.0, 260.0+20.0, blushCol, func(px, py float64) bool {
			dx := px - 120.0
			dy := py - 260.0
			return dx*dx+dy*dy <= 20.0*20.0
		})

		// 6. 深灰面部抿嘴嘴唇 (Detail 1)
		mouthCx, mouthCy, mouthA, mouthB := 210.0, 290.0, 20.0, 8.0
		drawShape(mouthCx-mouthA, mouthCy-mouthB, mouthCx+mouthA, mouthCy+mouthB, col3, func(px, py float64) bool {
			dx := px - mouthCx
			dy := py - mouthCy
			return (dx*dx)/(mouthA*mouthA)+(dy*dy)/(mouthB*mouthB) <= 1.0
		})

	case 3:
		// 风格 3：拼贴画风格 (图 4) - 左边主体覆盖在右边上方
		// 1. 先绘制右侧直立米黄色长方形脸 (Shape 2)
		faceCx, faceCy, faceW, faceH := 300.0, 250.0, 115.0, 240.0
		drawShape(faceCx-faceW/2, faceCy-faceH/2, faceCx+faceW/2, faceCy+faceH/2, col2, func(px, py float64) bool {
			return math.Abs(px-faceCx) <= faceW/2 && math.Abs(py-faceCy) <= faceH/2
		})

		// 2. 绘制右脸上的眼睛蓝色小圆点 (Detail 1)
		eyeCx, eyeCy, eyeR := 320.0, 180.0, 10.0
		drawShape(eyeCx-eyeR, eyeCy-eyeR, eyeCx+eyeR, eyeCy+eyeR, col3, func(px, py float64) bool {
			dx := px - eyeCx
			dy := py - eyeCy
			return dx*dx+dy*dy <= eyeR*eyeR
		})

		// 3. 绘制右脸上的腮红 (经典盐系淡黄)
		blushCol := color.RGBA{237, 216, 147, 255}
		blushCx, blushCy, blushR := 330.0, 265.0, 22.0
		drawShape(blushCx-blushR, blushCy-blushR, blushCx+blushR, blushCy+blushR, blushCol, func(px, py float64) bool {
			dx := px - blushCx
			dy := py - blushCy
			return dx*dx+dy*dy <= blushR*blushR
		})

		// 4. 绘制蓝色扁椭圆嘴巴 (Detail 1)
		mouthCx, mouthCy, mouthA, mouthB := 285.0, 295.0, 22.0, 10.0
		drawShape(mouthCx-mouthA, mouthCy-mouthB, mouthCx+mouthA, mouthCy+mouthB, col3, func(px, py float64) bool {
			dx := px - mouthCx
			dy := py - mouthCy
			return (dx*dx)/(mouthA*mouthA)+(dy*dy)/(mouthB*mouthB) <= 1.0
		})

		// 5. 后绘制左侧斜放橙色矩形 (Shape 1) - 此时将覆盖在右侧直立长方形的上方
		rectCx, rectCy, rectW, rectH, rectAngle := 175.0, 210.0, 90.0, 240.0, math.Pi/6.0
		cosR, sinR := math.Cos(rectAngle), math.Sin(rectAngle)
		drawShape(rectCx-150, rectCy-150, rectCx+150, rectCy+150, col1, func(px, py float64) bool {
			dx := px - rectCx
			dy := py - rectCy
			rx := dx*cosR + dy*sinR
			ry := -dx*sinR + dy*cosR
			return math.Abs(rx) <= rectW/2 && math.Abs(ry) <= rectH/2
		})

		// 6. 绘制斜放长方形上方的蓝色大圆点 (Detail 1)
		blueDotCx, blueDotCy, blueDotR := 175.0, 180.0, 22.0
		drawShape(blueDotCx-blueDotR, blueDotCy-blueDotR, blueDotCx+blueDotR, blueDotCy+blueDotR, col3, func(px, py float64) bool {
			dx := px - blueDotCx
			dy := py - blueDotCy
			return dx*dx+dy*dy <= blueDotR*blueDotR
		})

		// 7. 绘制紫色 L 鼻 (Detail 2) - 在最外层绘制，防止被左侧矩形遮挡
		noseW := 10.0
		drawShape(260.0-noseW/2, 195.0, 290.0, 265.0+noseW/2, col4, func(px, py float64) bool {
			insideVert := math.Abs(px-260.0) <= noseW/2 && py >= 195.0 && py <= 265.0
			insideHoriz := math.Abs(py-260.0) <= noseW/2 && px >= 260.0 && px <= 290.0
			return insideVert || insideHoriz
		})
	}

	// 5. 保存 PNG 文件
	filename := "avatar_" + userID + ".png"
	filePath := filepath.Join(uploadDir, filename)

	file, err := os.Create(filePath)
	if err != nil {
		return "", fmt.Errorf("create file: %w", err)
	}
	defer file.Close()

	if err := png.Encode(file, img); err != nil {
		return "", fmt.Errorf("encode png: %w", err)
	}

	return "/uploads/" + filename, nil
}