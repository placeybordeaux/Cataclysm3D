"""Civilian walkers. Unit joint frames, Y up, -Z forward.
'mantle' remains Drifter's disk and preference key for existing saves.
"""


def sculpt(api, model, part, close):
    m = api.M()
    pal, fix = api.pal, api.fix
    rake, drifter, maw = model == 'rake', model == 'mantle', model == 'maw'
    side = 1 if part.endswith('R') else -1
    skin, shade, hair = pal('skin'), pal('skin', .68), pal('hair', .65)
    cloth, pants = pal('shirt'), pal('pants')
    if drifter:
        pants = pal('pants', .57)
    ink, blood, lip = fix((15, 14, 18)), fix((106, 27, 33)), fix((149, 51, 48))
    teeth, linen = fix((203, 195, 161)), fix((165, 158, 134))
    jacket = fix((65, 82, 76))
    sleeve = jacket if drifter else linen if maw else cloth

    def shell(rows, *colors, n=8):
        # Horizontal sections (height, width, depth, x, z), bottom to top.
        m.loft(rows, n, lambda i, k: colors[min(i, len(colors)-1)])

    def patch(x, y, z, w, h, d, color, tip=1):
        m.block((x, y, z), (w, h, d), color, (tip, tip))

    if part == 'head':
        # Recessed temples, planar cheeks, a protruding nose and a heavy brow.
        shell([(-.56,.62,.72,0,-.11),(-.27,.94,.96,0,-.035),
               (.13,1,1.04),(.38,.91,.96),(.52,.52,.62)], shade,skin,skin,shade)
        for s in (-1,1):
            patch(.47*s,-.17,.01,.125,.23,.19,shade)
            patch(.192*s,-.10,-.475,.294,.178,.095,shade)
            patch(.19*s,-.105,-.524,.216,.124,.049,ink)
            patch(.218*s,.017,-.476,.34,.083,.11,hair,.84)
            if close:
                patch(.19*s-.038,-.083,-.551,.033,.029,.016,linen)
        patch(0,-.243,-.511,.143,.212,.174,shade,.56)
        patch(.017,-.465,-.447,.49 if maw else .36,.143,.088,blood)
        patch(0,-.507,-.514,.43 if maw else .32,.108,.045,ink)
        patch(.232,-.398,-.403,.092,.217,.082,blood,.54)
        if maw:
            # Patchy fringe, torn cheek, visible upper incisors.
            shell([(.23,1.01,1.02,0,.09),(.46,.88,.88,0,.12),(.57,.59,.62,0,.09)],hair,pal('hair'))
            patch(-.37,.18,-.27,.21,.34,.31,hair)
            patch(.32,-.255,-.411,.17,.16,.09,blood)
            for i in (-1,0,1):
                patch(.106*i,-.49,-.544,.092,.08,.04,teeth)
        elif rake:
            shell([(.12,1.04,1.06),(.38,1.09,1.1),(.6,.76,.78,.08,.04)],hair,pal('hair'))
            for i in range(3):
                patch(-.32+i*.15,.17+i*.068,-.418,.155,.32,.2,hair,1.25)
            patch(.398,.09,-.21,.16,.42,.42,hair)
        else:
            # A swept hairline, tucked behind the ears and gathered into a loose knot.
            # Lower the cap at the nape without dropping a fringe across the eyes.
            rings = m.loft([(.11,1.06,1.14,0,.01),(.32,1.09,1.12,-.02,.025),
                            (.51,.93,.96,-.055,.06),(.62,.51,.62,-.07,.08)], 10,
                           lambda i,k: hair if i == 0 else pal('hair',.89))
            for idx in rings[0]:
                x,y,z = m.v[idx]
                m.v[idx] = (x,y-.68*max(0,z+.24)+.15*x,z)
            shell([(.2,.37,.29,.14,.39),(.46,.64,.55,.16,.54),
                   (.69,.55,.51,.17,.52),(.8,.29,.29,.18,.48)],hair,pal('hair'),hair)
            shell([(-.43,.05,.065,-.42,-.37),(-.07,.14,.14,-.46,-.31),
                   (.26,.22,.24,-.39,-.31)],hair,pal('hair',.8),n=5)
    elif part == 'headJaw':
        shell([(-.52,.65,.68,0,-.16),(-.18,.93,.92,0,-.05),(.42,1,.96)],shade,skin)
        patch(0,.33,-.19,.78,.24,.75,blood)
        patch(0,.44,-.19,.64,.11,.59,ink)
        patch(.09,-.03,-.509,.17 if drifter else .26,.55,.056,blood,1.22)
        if maw:
            for i in (-1,0,1):
                patch(.142*i,.43,-.51,.12,.18,.082,teeth)
    elif part == 'torso':
        shell([(-.56,.97,1),(-.17,.85,.9),(.24,1.06,1.08),(.51,.91,.87)],
              pal('shirt',.7) if rake else sleeve, sleeve, sleeve)
        if drifter:
            patch(0,-.04,-.48,.49,1.02,.14,linen,.75)
            for s in (-1,1):
                shell([(-.88 if s<0 else -.72,.34,.31,.36*s,-.43),
                       (.08,.31,.34,.31*s,-.4),(.48,.29,.26,.29*s,-.34)],jacket,jacket,n=6)
                patch(.255*s,.31,-.562,.123,.35,.093,pal('shirt',.72),1.54)
                patch(.371*s,-.24,-.561,.195,.16,.073,pal('shirt',.64))
        elif rake:
            patch(.24,.21,-.46,.19,.19,.082,pal('shirt',.68))
            for i in range(3):
                patch(-.31+i*.135,-.55,-.393,.131,.31-i*.07,.13,cloth)
        else:
            for s in (-1,1):
                patch(s*.23,.054,-.462,.083,.85,.147,pants)
            patch(0,-.31,-.466,.78,.36,.155,pants)
        # Bite stain starts at the collar and trails down one side.
        patch(0,.437,-.411,.43,.153,.187,shade,.71)
        for x,y,w,h in [(.055,.31,.22,.24),(.123,.142,.105,.26),(-.064,.192,.077,.14)]:
            patch(x,y,-.514,w,h,.108,blood,.8)
        if close:
            patch(.14,-.055,-.511,.046,.087,.081,lip)
    elif part in ('torsoHump','torsoBelly') or part.startswith('uArmDelt'):
        shell([(-.51,.69,.69),(.06,1.09,1.14),(.48,.67,.68)],sleeve,sleeve,n=6)
    elif part.startswith('uArm'):
        end = -.49 if drifter else -.19 if rake else .04
        shell([(-.54,.86,.86),(end,.98,1),(end+.074,1.19,1.16),(.54,1.09,1.09)],
              skin, pal('shirt',.65) if rake else sleeve, sleeve,n=6)
        if not drifter:
            patch(.31*side,end-.06,-.21,.33,.23,.27,sleeve,1.18)
    elif part.startswith('fArm'):
        if drifter:
            shell([(-.54,.77,.76),(-.27,.94,.95),(-.15,1.28,1.23),(.54,1.13,1.12)],
                  skin, pal('shirt',.7), jacket,n=6)
        else:
            shell([(-.54,.76,.77),(.11,1.07,1.09),(.54,.91,.91)],skin,shade,n=6)
            if side == 1:
                patch(0,.11,-.45,.48,.17,.17,blood,.73)
                patch(.12,-.028,-.43,.15,.23,.13,lip)
    elif part.startswith('hand'):
        shell([(-.19,1.06,.92),(.16,1.04,1.13),(.56,.71,.95)],skin,shade,n=6)
        for i in (-1,0,1):
            length = (.55 if rake else .44) - abs(i)*.092
            patch(i*.305,-.12-length/2,-.093,.245,length,.56,skin if i!=side else shade,1.12)
        patch(-side*.51,-.028,-.21,.26,.4,.58,skin)
    elif part.startswith(('thigh','shin')):
        thigh = part.startswith('thigh')
        shell([(-.54,.91,.97),(-.27,1.01,1.04),(.21,1.05,1.12),(.54,1.02,1.02)],
              pal('pants',.69),pants,pal('pants',.84),n=6)
        if thigh and rake and side == 1:
            patch(0,-.36,-.445,.69,.195,.156,shade,.83)
            patch(.108,-.35,-.525,.34,.104,.046,blood)
        if thigh and drifter:
            patch(side*.44,.02,0,.21,.46,.73,pal('pants',.49),.94)
            patch(side*.49,.18,0,.18,.13,.77,pal('pants',.65))
        if not thigh:
            patch(0,-.39,0,1.01,.135,1.05,pal('pants',.58))
    elif part.startswith('foot'):
        shell([(-.53,1.1,1.18),(-.23,1.11,1.16),(.14,1.06,1.08),(.55,.84,.62,0,.19)],
              ink,pal('shoes'),pal('shoes',.77))
        if close:
            patch(0,.21,-.143,.61,.12,.32,pal('shoes',1.35))
    elif part == 'hips':
        shell([(-.53,1.07,1.1),(.24,.97,1),(.55,1.02,1.08)],pants,hair)
        patch(.063,.3,-.5,.22,.33,.126,linen)
    elif part == 'neck':
        shell([(-.56,1.17,1.23),(.56,1.1,1.09)],shade,n=6)
    else:
        raise ValueError(part)
    return m
